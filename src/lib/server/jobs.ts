import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Executor da fila durável (tabela jobs). Regras no banco: claim_jobs / finish_job.
 *  - uma locadora lenta não segura as outras: poucos trabalhos em paralelo, uma vez de cada;
 *  - o que não couber no tempo continua na fila e é retomado na próxima execução;
 *  - envio sem resposta fica "incerto" e nunca é repetido sozinho.
 */
export interface Job {
  id: string;
  organization_id: string | null;
  kind: string;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
}

/** Provedor não respondeu: pode ter entregue. */
export class UncertainError extends Error {}
/** Não adianta tentar de novo (dado inválido, cadastro incompleto). */
export class PermanentError extends Error {}

export interface JobContext {
  job: Job;
  /** Chamar imediatamente antes do provedor. Lança se outro processo assumiu o trabalho. */
  effect(): Promise<void>;
}
export type JobHandler = (ctx: JobContext) => Promise<Record<string, unknown> | void>;

export async function enqueue(db: SupabaseClient, org: string | null, kind: string, key: string, payload: Record<string, unknown> = {}, opts: { runAt?: string; max?: number } = {}) {
  const { data, error } = await db.rpc("enqueue_job", { p_org: org, p_kind: kind, p_key: key, p_payload: payload, p_run_at: opts.runAt ?? null, p_max: opts.max ?? 4 });
  if (error) throw new Error(`fila: ${error.message}`);
  return data as string | null;
}

export interface DrainReport {
  claimed: number;
  done: number;
  retried: number;
  failed: number;
  uncertain: number;
  /** Ainda há trabalho vencido: chame de novo. */
  more: boolean;
}

export async function drain(
  db: SupabaseClient,
  handlers: Record<string, JobHandler>,
  opts: { deadline: number; parallel?: number; leaseSeconds?: number; now?: () => number; /** Folga para terminar o que já começou. */ reserveMs?: number; run?: (job: Job, fn: () => Promise<void>) => Promise<void> },
): Promise<DrainReport> {
  const worker = crypto.randomUUID();
  const now = opts.now ?? Date.now;
  const kinds = Object.keys(handlers);
  const report: DrainReport = { claimed: 0, done: 0, retried: 0, failed: 0, uncertain: 0, more: false };
  const count = { done: "done", pending: "retried", failed: "failed", uncertain: "uncertain" } as const;

  const claim = async (limit: number) => {
    const { data, error } = await db.rpc("claim_jobs", { p_worker: worker, p_limit: limit, p_lease_seconds: opts.leaseSeconds ?? 120, p_kinds: kinds });
    if (error) throw new Error(`fila: ${error.message}`);
    return (data ?? []) as Job[];
  };
  const execute = async (job: Job) => {
    let outcome = "done", message: string | null = null, result: Record<string, unknown> | void = undefined;
    try {
      const body = async () => {
        result = await handlers[job.kind]({
          job,
          effect: async () => {
            const { data, error } = await db.rpc("job_effect_started", { p_id: job.id, p_worker: worker });
            if (error || data !== true) throw new Error("O trabalho passou para outro processo.");
          },
        });
      };
      await (opts.run ? opts.run(job, body) : body());
    } catch (e) {
      message = (e as Error).message || "Falha sem detalhe.";
      outcome = e instanceof UncertainError ? "uncertain" : e instanceof PermanentError ? "failed" : "retry";
    }
    const { data } = await db.rpc("finish_job", { p_id: job.id, p_worker: worker, p_outcome: outcome, p_error: message, p_result: result ?? null });
    const key = count[data as keyof typeof count];
    if (key) report[key]++;
  };

  // Cada linha pega um trabalho por vez: a lenta ocupa só a própria linha.
  const lane = async () => {
    while (now() + (opts.reserveMs ?? 15_000) < opts.deadline) {
      const [job] = await claim(1);
      if (!job) return;
      report.claimed++;
      await execute(job);
    }
    report.more = true;
  };
  await Promise.all(Array.from({ length: opts.parallel ?? 4 }, lane));
  return report;
}

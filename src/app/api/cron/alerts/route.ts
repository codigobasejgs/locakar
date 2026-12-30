import { after } from "next/server";
import { ALERT_HANDLERS, orgRunner, planDay } from "@/lib/server/alert-jobs";
import { drain } from "@/lib/server/jobs";
import { globalDb, scoped, siteUrl } from "@/lib/server/org-context";
import { todaySP } from "@/lib/utils";

/**
 * Rotina diária (Vercel Cron às 11h UTC, ver vercel.json). Só planeja e executa a fila durável:
 *  1. manutenção do dia (parcelas, testes grátis, limpezas);
 *  2. um planejamento por locadora ativa;
 *  3. executa a fila até perto do limite da função (60 s).
 * Sobrou trabalho? A própria rota chama a continuação (até MAX_HOPS vezes); se a chamada falhar,
 * nada se perde: a fila fica no banco e a próxima execução retoma. Repetir a rota não duplica envio.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const MAX_HOPS = 40;

export const GET = scoped(async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return Response.json({ error: "Não autorizado." }, { status: 401 });
  if (!process.env.SUPABASE_SECRET_KEY) return Response.json({ error: "SUPABASE_SECRET_KEY não configurada." }, { status: 500 });
  const deadline = Date.now() + 52_000;
  const hop = Math.max(0, Number(new URL(request.url).searchParams.get("hop")) || 0);
  const db = globalDb(), day = todaySP();
  const errors: string[] = [];

  let planned = 0;
  if (hop === 0) {
    // Falha em uma etapa não impede as outras.
    for (const fn of ["advance_open_rentals", "expire_trials", "prune_notifications", "purge_tenant_data", "prune_jobs"]) {
      const { error } = await db.rpc(fn);
      if (error) errors.push(`${fn}: ${error.message}`);
    }
    const { data: orgs, error } = await db.from("organizations").select("id").in("status", ["active", "trial", "past_due"]);
    if (error) return Response.json({ error: error.message }, { status: 500 });
    await planDay(orgs ?? [], day);
    planned = orgs?.length ?? 0;
  }
  const report = await drain(db, ALERT_HANDLERS, { deadline, run: orgRunner() });
  if (errors.length) console.error("[cron]", errors.join(" | "));

  if (report.more && hop < MAX_HOPS)
    after(async () => {
      // Basta a requisição sair: a continuação roda em outra execução da função.
      await fetch(`${siteUrl()}/api/cron/alerts?hop=${hop + 1}`, { headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(4000) }).catch(() => {});
    });
  return Response.json({ date: day, hop, planned, ...report, errors });
});

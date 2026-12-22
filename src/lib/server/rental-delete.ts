import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isGateway } from "@/lib/gateways";
import { HttpError } from "@/lib/server/supabase";

/**
 * Exclusão definitiva de locação pelo proprietário. Ordem: conferir versão → encerrar cobranças e assinaturas que
 * continuam vivas fora do sistema → apagar tudo em uma transação (delete_rental_permanently, que arquiva uma cópia).
 * O que não puder ser encerrado volta em `pending`: nada é apagado até o proprietário confirmar (`force`).
 */
export interface ExternalClosers {
  asaas(txId: string): Promise<unknown>;
  gateway(txId: string): Promise<unknown>;
  signature(processId: string): Promise<unknown>;
}
export type DeleteResult = { deleted: true; summary: Record<string, unknown> } | { deleted: false; pending: string[] };

const OPEN_TX = ["started", "link_created", "awaiting_confirmation"];
const OPEN_SIGNATURE = ["sending", "awaiting_signature", "partially_signed"];
const reason = (e: unknown) => (e instanceof Error ? e.message : "erro desconhecido").slice(0, 160);

export async function deleteRentalAsOwner(
  db: SupabaseClient,
  p: { orgId: string; userId: string; role: string; rentalId: unknown; version: unknown; force: boolean; ip: string | null },
  close: ExternalClosers,
): Promise<DeleteResult> {
  if (p.role !== "owner") throw new HttpError(403, "Somente o proprietário da locadora pode excluir uma locação.");
  if (typeof p.rentalId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(p.rentalId)) throw new HttpError(400, "Locação inválida.");
  if (typeof p.version !== "string" || Number.isNaN(Date.parse(p.version))) throw new HttpError(400, "Recarregue a página antes de excluir.");

  // Confere antes de cancelar qualquer cobrança: a tela pode estar desatualizada.
  const { data: rental, error } = await db.from("rentals").select("id").eq("id", p.rentalId).eq("updated_at", p.version).maybeSingle();
  if (error) throw new HttpError(503, "Não foi possível conferir a locação. Nada foi excluído.");
  if (!rental) throw new HttpError(409, "A locação mudou ou não existe mais. Recarregue a página e confira antes de excluir.");

  const [txs, contracts] = await Promise.all([
    db.from("payment_transactions").select("id,provider,status").eq("rental_id", p.rentalId).in("status", OPEN_TX),
    db.from("contracts").select("id").eq("rental_id", p.rentalId),
  ]);
  if (txs.error || contracts.error) throw new HttpError(503, "Não foi possível verificar os vínculos. Nada foi excluído.");
  const contractIds = (contracts.data ?? []).map((c) => c.id as string);
  const processes = contractIds.length
    ? await db.from("contract_signature_processes").select("id").in("contract_id", contractIds).in("status", OPEN_SIGNATURE)
    : { data: [], error: null };
  if (processes.error) throw new HttpError(503, "Não foi possível verificar as assinaturas. Nada foi excluído.");

  const pending: string[] = [];
  for (const tx of txs.data ?? []) {
    const id = tx.id as string;
    try {
      if (tx.provider === "asaas") await close.asaas(id);
      else if (isGateway(tx.provider)) {
        await close.gateway(id);
        pending.push("Link de pagamento cancelado aqui, mas ainda pode aceitar pagamento por até 3 dias no provedor.");
      } else pending.push("Cobrança InfinitePay em aberto: o link não pode ser cancelado pelo sistema.");
    } catch (e) {
      // Já foi paga ou cancelada no provedor enquanto isso: não é mais uma pendência.
      const { data: now } = await db.from("payment_transactions").select("status").eq("id", id).maybeSingle();
      if (!now || OPEN_TX.includes(now.status as string)) pending.push(`Cobrança ${tx.provider === "asaas" ? "Asaas" : tx.provider} não cancelada: ${reason(e)}`);
    }
  }
  for (const s of processes.data ?? []) {
    try {
      await close.signature(s.id as string);
    } catch (e) {
      pending.push(`Assinatura na Autentique não cancelada: ${reason(e)}`);
    }
  }
  if (pending.length && !p.force) return { deleted: false, pending: [...new Set(pending)] };

  const { data, error: failed } = await db.rpc("delete_rental_permanently", { p_org: p.orgId, p_user: p.userId, p_rental: p.rentalId, p_version: p.version, p_force: p.force, p_ip: p.ip });
  if (failed) {
    const status = { "42501": 403, P0002: 404, "40001": 409, "55000": 409 }[failed.code ?? ""];
    if (status) throw new HttpError(status, failed.message);
    console.error("[locacao] exclusão:", failed.code, failed.message);
    throw new HttpError(failed.code === "PGRST202" ? 503 : 500, failed.code === "PGRST202" ? "Exclusão ainda não instalada no banco." : "Não foi possível excluir a locação. Nada foi apagado.");
  }
  return { deleted: true, summary: (data ?? {}) as Record<string, unknown> };
}

/**
 * Prévia das parcelas em aberto de uma locação: o que é só previsão, o que já é dívida e o que tem vínculo para conferir.
 * Nunca grava nem sugere cancelar: a decisão é da locadora. Valor que não se sabe fica nulo e fora do total. Puro.
 */
import { cents, receiptBalance, receiptReceived } from "./finance";
import type { Receipt, Rental } from "@/types";

export interface ReceiptLink { receipt_id: string; status: string; provider?: string | null }
export type ReceiptState = "prevista" | "vencida" | "emitida" | "sem_confirmacao" | "agendada" | "comprovante" | "contestada" | "parcial" | "paga" | "cancelada";
export const RECEIPT_STATE: Record<ReceiptState, { label: string; note: string; review: boolean }> = {
  prevista: { label: "Previsão", note: "Ainda não venceu e nada foi emitido.", review: false },
  vencida: { label: "Dívida vencida", note: "Já venceu antes do encerramento ou de hoje. Continua devida.", review: false },
  emitida: { label: "Cobrança emitida", note: "Há cobrança aberta no provedor. Encerrar aqui não encerra lá.", review: true },
  sem_confirmacao: { label: "Sem confirmação", note: "O provedor não confirmou se recebeu ou cancelou.", review: true },
  agendada: { label: "Débito agendado", note: "Pix Automático agendado.", review: true },
  comprovante: { label: "Comprovante em análise", note: "O cliente diz que pagou.", review: true },
  contestada: { label: "Contestada", note: "Em discussão: não cobrar nem cancelar antes da decisão.", review: true },
  parcial: { label: "Parte paga", note: "Entrou dinheiro. Cancelar o resto exige decisão.", review: true },
  paga: { label: "Paga", note: "Dinheiro recebido.", review: false },
  cancelada: { label: "Cancelada", note: "Fora da cobrança e das previsões.", review: false },
};
// Estados de payment_transactions e auto_pix_charges. "Pago" lá e aberto aqui também é divergência a conferir.
const OPEN = new Set(["link_created", "sent"]), UNSURE = new Set(["started", "awaiting_confirmation", "amount_mismatch", "sending", "paid", "refunded", "chargeback"]);

export function receiptState(r: Receipt, links: ReceiptLink[], cutoff: string): ReceiptState {
  if (r.paid) return "paga";
  if (r.cancelled) return "cancelada";
  if (r.disputed) return "contestada";
  if (receiptReceived(r) > 0) return "parcial";
  if (r.proofUrl) return "comprovante";
  const mine = links.filter((l) => l.receipt_id === r.id);
  if (mine.some((l) => UNSURE.has(l.status))) return "sem_confirmacao";
  if (mine.some((l) => l.status === "scheduled")) return "agendada";
  if (mine.some((l) => OPEN.has(l.status))) return "emitida";
  return r.dueDate <= cutoff ? "vencida" : "prevista";
}

export interface PreviewRow { state: ReceiptState; count: number; cents: number; unknown: number; first: string; last: string; ids: string[]; review: boolean }
/** `cutoff`: fim do contrato, se já encerrou; senão hoje. O que vence até lá é dívida constituída. */
export function previewReceipts(rental: Pick<Rental, "receipts" | "endDate" | "status">, links: ReceiptLink[], today: string) {
  const closed = rental.status === "finished" || rental.status === "cancelled", cutoff = closed && rental.endDate && rental.endDate < today ? rental.endDate : today, map = new Map<ReceiptState, PreviewRow>();
  for (const r of rental.receipts) {
    const state = receiptState(r, links, cutoff), row = map.get(state) ?? { state, count: 0, cents: 0, unknown: 0, first: r.dueDate, last: r.dueDate, ids: [], review: RECEIPT_STATE[state].review }, known = typeof r.amount === "number" && Number.isFinite(r.amount);
    row.count++; row.ids.push(r.id); row.first = r.dueDate < row.first ? r.dueDate : row.first; row.last = r.dueDate > row.last ? r.dueDate : row.last;
    if (!known) row.unknown++; else row.cents += state === "paga" ? cents(receiptReceived(r)) : state === "cancelada" ? cents(r.amount) : cents(receiptBalance(r));
    map.set(state, row);
  }
  const rows = (Object.keys(RECEIPT_STATE) as ReceiptState[]).flatMap((s) => map.get(s) ?? []), open = rows.filter((r) => r.state !== "paga" && r.state !== "cancelada");
  return { cutoff, rows, openCount: open.reduce((n, r) => n + r.count, 0), openCents: open.reduce((n, r) => n + r.cents, 0), reviewCount: open.filter((r) => r.review).reduce((n, r) => n + r.count, 0), afterEnd: closed ? rental.receipts.filter((r) => !r.paid && !r.cancelled && r.dueDate > cutoff).length : 0 };
}

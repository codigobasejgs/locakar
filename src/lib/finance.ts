/**
 * Motor financeiro único: painel, gráficos, visão do veículo, relatórios, exportações e WhatsApp usam só daqui.
 *
 * Duas visões que não se misturam:
 *  - VENCIMENTO (previsto): parcelas pelo dia do vencimento e pelo valor combinado.
 *  - CAIXA (realizado): dinheiro que entrou ou saiu, na data efetiva e pelo valor liquidado.
 * Caução não é receita: nunca passa por aqui (ver extrato da caução).
 * Puro, em centavos por dentro. Testado em scripts/check-finance.ts.
 */
import type { Collections } from "@/repositories/types";
import type { CashEntry, Receipt, Rental } from "@/types";
import { newId } from "./utils";

export const cents = (v: number | null | undefined) => Math.round((v ?? 0) * 100);
export const money = (c: number) => c / 100;
const total = (rows: { amount: number }[]) => money(rows.reduce((acc, r) => acc + cents(r.amount), 0));
export const inRange = (iso: string | undefined, from?: string, to?: string) => Boolean(iso) && (!from || iso! >= from) && (!to || iso! <= to);

/* ---------- Parcela: histórico de dinheiro ---------- */

export interface CashMove extends CashEntry {
  /** Por que a data ou o valor é uma estimativa (registro antigo sem o dado). */
  estimated?: string;
}

const net = (moves: { amount: number }[]) => moves.reduce((acc, m) => acc + cents(m.amount), 0);

/**
 * Dinheiro que passou por uma parcela. Baixas simples não gravam histórico: são lidas de paidAt/amountPaid.
 * O histórico (`cash`) só existe quando houve pagamento parcial ou estorno.
 */
export function receiptMoves(r: Receipt): CashMove[] {
  const moves: CashMove[] = [...(r.cash ?? [])];
  const missing = r.paid ? cents(r.amountPaid ?? r.amount) - net(moves) : 0;
  if (missing > 0) {
    const estimated = [!r.paidAt && "sem data de pagamento: usa o vencimento", r.amountPaid == null && "sem valor pago: usa o valor da parcela"].filter(Boolean).join("; ");
    moves.push({ id: `${r.id}:baixa`, at: r.paidAt || r.dueDate, amount: money(missing), kind: "payment", method: r.paymentMethod, ...(estimated ? { estimated } : {}) });
  }
  return moves;
}

/** Líquido recebido da parcela (pagamentos menos estornos). */
export const receiptReceived = (r: Receipt) => money(net(receiptMoves(r)));

/** Principal ainda em aberto (sem multa e juros). */
export const receiptBalance = (r: Receipt) => (r.paid || r.cancelled ? 0 : money(Math.max(0, cents(r.amount) - net(r.cash ?? []))));

/** Diferença entre o liquidado e o combinado: encargos (multa/juros) ou desconto. */
export function receiptAdjust(r: Receipt) {
  const diff = r.paid ? net(receiptMoves(r)) - cents(r.amount) : 0;
  return { extra: money(Math.max(0, diff)), discount: money(Math.max(0, -diff)) };
}

export interface Settlement {
  amount: number;
  at: string;
  method?: string;
  notes?: string;
  by?: string;
  proofUrl?: string;
  ref?: string;
}

const payment = (s: Settlement): CashEntry => ({ id: newId(), at: s.at, amount: s.amount, kind: "payment", ...(s.method ? { method: s.method } : {}), ...(s.ref ? { ref: s.ref } : {}) });

/** Baixa total: quita a parcela mesmo com valor diferente (encargos ou desconto combinado). */
export function settleReceipt(r: Receipt, s: Settlement): Receipt {
  const cash = r.cash?.length ? [...r.cash, payment(s)] : undefined;
  return {
    ...r,
    paid: true,
    paidAt: s.at,
    amountPaid: cash ? money(net(cash)) : s.amount,
    paymentMethod: s.method,
    ...(cash ? { cash } : {}),
    ...(s.notes !== undefined ? { notes: s.notes || undefined } : {}),
    ...(s.by ? { settledBy: s.by } : {}),
    ...(s.proofUrl ? { proofUrl: s.proofUrl } : {}),
  };
}

/** Pagamento parcial: registra o dinheiro e mantém o restante em aberto. Quita sozinho quando completa o valor. */
export function payPartially(r: Receipt, s: Settlement): Receipt {
  if (cents(s.amount) >= cents(receiptBalance(r))) return settleReceipt(r, s);
  return { ...r, cash: [...(r.cash ?? []), payment(s)], ...(s.notes !== undefined ? { notes: s.notes || undefined } : {}) };
}

/**
 * Estorno: o dinheiro sai na data do estorno; a entrada original continua no mês em que aconteceu.
 * `ref` (id no provedor) impede o mesmo estorno de contar duas vezes.
 */
export function refundReceipt(r: Receipt, s: { at: string; amount?: number; ref?: string; note?: string }): Receipt {
  const moves = receiptMoves(r);
  if (s.ref && moves.some((m) => m.kind === "refund" && m.ref === s.ref)) return r;
  const value = Math.min(net(moves), s.amount ? cents(s.amount) : net(moves));
  if (value <= 0) return r;
  const history: CashEntry[] = moves.map(({ id, at, amount, kind, method, ref }) => ({ id, at, amount, kind, ...(method ? { method } : {}), ...(ref ? { ref } : {}) }));
  return {
    ...r,
    cash: [...history, { id: newId(), at: s.at, amount: money(-value), kind: "refund", ...(s.ref ? { ref: s.ref } : {}) }],
    paid: false,
    paidAt: undefined,
    amountPaid: undefined,
    paymentMethod: undefined,
    settledBy: undefined,
    notes: [r.notes, s.note].filter(Boolean).join(" · ") || undefined,
  };
}

/** Corrige uma baixa marcada por engano: apaga só a última entrada, sem criar saída de caixa. */
export function undoSettlement(r: Receipt): Receipt {
  const last = r.cash?.at(-1);
  const cash = last?.kind === "payment" ? r.cash!.slice(0, -1) : r.cash;
  return { ...r, paid: false, paidAt: undefined, amountPaid: undefined, paymentMethod: undefined, settledBy: undefined, cash: cash?.length ? cash : undefined };
}

/* ---------- Lançamentos ---------- */

type Books = Pick<Collections, "rentals" | "expenses" | "maintenance" | "fines">;
export type FlowSource = "receipt" | "refund" | "expense" | "maintenance" | "fine";
export interface FlowEntry {
  id: string;
  source: FlowSource;
  /** Data efetiva (caixa) ou vencimento (previsto). */
  date: string;
  /** Positivo entra, negativo sai. */
  amount: number;
  label: string;
  rentalId?: string;
  clientId?: string;
  vehicleId?: string;
  estimated?: string;
}

/** Tudo que entrou e saiu do caixa, com origem rastreável. */
export function cashFlow(data: Books, from?: string, to?: string): FlowEntry[] {
  const out: FlowEntry[] = [];
  // Locação cancelada continua aqui: o dinheiro recebido antes do cancelamento existiu.
  for (const r of data.rentals)
    for (const x of r.receipts)
      for (const m of receiptMoves(x))
        out.push({
          id: `${x.id}:${m.id}`,
          source: m.kind === "refund" ? "refund" : "receipt",
          date: m.at,
          amount: m.amount,
          label: m.kind === "refund" ? "Estorno de parcela" : x.description || "Parcela da locação",
          rentalId: r.id,
          clientId: r.clientId,
          vehicleId: r.vehicleId,
          estimated: m.estimated,
        });
  // Nota da oficina lançada em Despesas e ligada à manutenção conta uma vez só (pela despesa paga).
  const linked = new Set(data.expenses.filter((e) => e.paid).map((e) => e.maintenanceId).filter(Boolean));
  for (const e of data.expenses) if (e.paid) out.push({ id: e.id, source: "expense", date: e.date, amount: -e.amount, label: e.description, vehicleId: e.vehicleId });
  for (const m of data.maintenance) if (m.status === "done" && m.amount && !linked.has(m.id)) out.push({ id: m.id, source: "maintenance", date: m.date, amount: -m.amount, label: m.description, vehicleId: m.vehicleId });
  for (const f of data.fines) if (f.paidBy === "company" && f.paymentDate && f.amountPaid) out.push({ id: f.id, source: "fine", date: f.paymentDate, amount: -f.amountPaid, label: `Multa ${f.noticeNumber}`, vehicleId: f.vehicleId });
  return out.filter((x) => inRange(x.date, from, to)).sort((a, b) => a.date.localeCompare(b.date));
}

/** Parcelas previstas pelo vencimento (canceladas ficam fora; pagas continuam: foram devidas). */
export function dueFlow(data: Pick<Collections, "rentals">, from?: string, to?: string): FlowEntry[] {
  return data.rentals.flatMap((r) =>
    r.receipts
      .filter((x) => (x.paid || (!x.cancelled && r.status !== "cancelled")) && inRange(x.dueDate, from, to))
      .map((x) => ({ id: x.id, source: "receipt" as const, date: x.dueDate, amount: x.amount, label: x.description || "Parcela da locação", rentalId: r.id, clientId: r.clientId, vehicleId: r.vehicleId })),
  );
}

export interface FinanceSummary {
  /** Vencimento. */
  previsto: number;
  /** Caixa: recebido bruto, estornos e líquido (receitas). */
  recebido: number;
  estornos: number;
  receitas: number;
  /** Encargos e descontos das parcelas quitadas no período. */
  encargos: number;
  descontos: number;
  despesas: number;
  saldo: number;
  /** Lançamentos com data ou valor estimado. */
  estimados: number;
  valorEstimado: number;
}

export function financeSummary(data: Books, from?: string, to?: string): FinanceSummary {
  const flow = cashFlow(data, from, to);
  const pick = (...sources: FlowSource[]) => cents(total(flow.filter((x) => sources.includes(x.source))));
  const recebido = pick("receipt");
  const estornos = Math.abs(pick("refund"));
  const despesas = Math.abs(pick("expense", "maintenance", "fine"));
  const settled = data.rentals.flatMap((r) => r.receipts).filter((x) => x.paid && inRange(x.paidAt || x.dueDate, from, to)).map(receiptAdjust);
  const guess = flow.filter((x) => x.estimated);
  return {
    previsto: total(dueFlow(data, from, to)),
    recebido: money(recebido),
    estornos: money(estornos),
    receitas: money(recebido - estornos),
    encargos: total(settled.map((s) => ({ amount: s.extra }))),
    descontos: total(settled.map((s) => ({ amount: s.discount }))),
    despesas: money(despesas),
    saldo: money(recebido - estornos - despesas),
    estimados: guess.length,
    valorEstimado: total(guess),
  };
}

/** Mesmo veículo, mesmo valor e até 3 dias de diferença: provável nota da oficina lançada duas vezes. Só avisa. */
export function possibleDoubleCosts(data: Pick<Collections, "expenses" | "maintenance">) {
  const linked = new Set(data.expenses.map((e) => e.maintenanceId).filter(Boolean));
  const day = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / 86_400_000;
  return data.maintenance
    .filter((m) => m.status === "done" && m.amount && !linked.has(m.id))
    .flatMap((m) =>
      data.expenses
        .filter((e) => e.paid && !e.maintenanceId && e.vehicleId === m.vehicleId && cents(e.amount) === cents(m.amount) && Math.abs(day(e.date) - day(m.date)) <= 3)
        .map((e) => ({ maintenanceId: m.id, expenseId: e.id, amount: e.amount, label: e.description })),
    );
}

/** Multas pagas sem dizer quem pagou: ficam fora do caixa até a equipe informar. */
export const finesWithoutPayer = (data: Pick<Collections, "fines">, from?: string, to?: string) => data.fines.filter((f) => f.amountPaid && !f.paidBy && inRange(f.paymentDate, from, to));

/** Recebido por uma locação (líquido de estornos). */
export const rentalCash = (r: Pick<Rental, "receipts">) => money(r.receipts.reduce((acc, x) => acc + net(receiptMoves(x)), 0));

/** Explicação que acompanha cada indicador na tela. */
export const FINANCE_HELP = {
  previsto: "Soma das parcelas pelo dia do vencimento e pelo valor combinado, pagas ou não. Parcelas canceladas ficam fora.",
  receitas: "Dinheiro que entrou na data em que foi pago, com multa e juros, menos os estornos do período. Caução não entra.",
  despesas: "Despesas marcadas como pagas, manutenções concluídas e multas pagas pela locadora. A nota da oficina ligada à manutenção conta uma vez.",
  saldo: "Receitas menos despesas do mesmo período, pela data em que o dinheiro entrou ou saiu.",
} as const;

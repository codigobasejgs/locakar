/** Itens 13 (leitura de extrato), 28 (arquivo do contador), 29 (economia da plataforma) e 30 (combustível ANP). Puro. */
import { csvCell } from "./analytics";
import { brDate, brNumber } from "./importer";

/* ---------- 13. Extrato do provedor ou do banco ---------- */

export const STATEMENT_PROVIDERS = [
  { value: "asaas", label: "Asaas" }, { value: "infinitepay", label: "InfinitePay" }, { value: "mercadopago", label: "Mercado Pago" }, { value: "pagbank", label: "PagBank" }, { value: "pagarme", label: "Pagar.me" }, { value: "pix", label: "Pix de chave fixa" }, { value: "banco", label: "Extrato do banco" },
];
const COLS: Record<string, RegExp> = {
  externalId: /^(id|c[oó]digo|identificador|nsu|transa[cç][aã]o|payment.?id|id da (cobran[cç]a|transa[cç][aã]o)|e2e|end.?to.?end|documento)/i,
  date: /^(data(?! (dispon|de cr|de libera))|date|pago em|data (de |do )?(pagamento|movimento))/i, availableOn: /(dispon[ií]vel|cr[eé]dito|libera[cç][aã]o)/i,
  gross: /^(valor bruto|bruto|valor$|valor \(|valor da (cobran|transa)|amount|gross)/i, fee: /(tarifa|taxa|fee)/i, net: /(l[ií]quido|net)/i, kind: /^(tipo|opera[cç][aã]o|evento|status)/i, payer: /(pagador|cliente|nome|payer|remetente)/i, description: /(descri[cç][aã]o|hist[oó]rico|memo)/i,
};
export interface StatementLine { line: number; externalId: string; kind: string; grossCents: number; feeCents?: number; netCents?: number; date: string; availableOn?: string; payer?: string; description?: string }
export function readStatement(rows: string[][]): { lines: StatementLine[]; errors: { line: number; message: string }[]; missing: string[] } {
  const at = rows.findIndex((r) => r.some((c) => COLS.date.test(c)) && r.some((c) => COLS.gross.test(c))), header = rows[at] ?? [];
  const col = Object.fromEntries(Object.entries(COLS).map(([k, re]) => [k, header.findIndex((h) => re.test(h.trim()))])), missing = [col.externalId < 0 && "identificador", col.date < 0 && "data", col.gross < 0 && "valor"].filter(Boolean) as string[];
  if (at < 0 || missing.length) return { lines: [], errors: [], missing: missing.length ? missing : ["data", "valor"] };
  const lines: StatementLine[] = [], errors: { line: number; message: string }[] = [];
  rows.slice(at + 1).forEach((r, i) => {
    const get = (k: string) => (col[k] >= 0 ? (r[col[k]] ?? "").trim() : ""), n = (k: string) => { const v = brNumber(get(k)); return v == null ? undefined : Math.round(v * 100); }, line = at + i + 2;
    const gross = n("gross"), date = brDate(get("date")), id = get("externalId");
    if (gross == null || !date || !id) return void errors.push({ line, message: !id ? "Sem identificador" : !date ? "Data inválida" : "Valor inválido" });
    const kindText = `${get("kind")} ${get("description")}`, kind = /charge.?back|contesta/i.test(kindText) ? "chargeback" : /estorn|reembols|refund|devolu/i.test(kindText) ? "refund" : "payment";
    // Saída comum do banco (pagamento de conta) não é recebimento.
    if (gross < 0 && kind === "payment") return void errors.push({ line, message: "Saída ignorada: não é recebimento nem estorno" });
    const fee = n("fee"), net = n("net");
    lines.push({ line, externalId: id, kind, grossCents: Math.abs(gross), ...(fee != null ? { feeCents: Math.abs(fee) } : {}), ...(net != null ? { netCents: Math.abs(net) } : {}), date, ...(brDate(get("availableOn")) ? { availableOn: brDate(get("availableOn"))! } : {}), ...(get("payer") ? { payer: get("payer") } : {}), ...(get("description") ? { description: get("description") } : {}) });
  });
  return { lines, errors, missing: [] };
}

/* ---------- 28. Arquivo do contador ---------- */

export const CLOSING_CATEGORY: Record<string, string> = {
  rent: "Locação", late_charges: "Multa e juros recebidos", refund: "Estorno de locação", refund_charges: "Estorno de encargos", expense: "Despesa", maintenance: "Manutenção", fine: "Multa de trânsito paga",
  provider_fee: "Tarifa de recebimento", owner_payout: "Repasse a proprietário", deposit_in: "Caução recebida", deposit_out: "Caução devolvida", deposit_withheld: "Caução retida (apropriada)", deposit_adjust: "Ajuste de caução",
};
export interface ClosingRow { event_key: string; category: string; on_date: string; cents: number; unit_id: string | null; cost_center_id: string | null; vehicle_id: string | null; rental_id: string | null; client_id: string | null; label: string | null; adjustment: boolean; estimated: boolean }
/** Layout FROTA-1.0: cabeçalho com controle, linhas e rodapé com totais. Mesmo mês fechado = mesmo arquivo. */
export function closingFile(p: { month: string; layout: string; sha256: string; org: string; document: string }, rows: ClosingRow[], look: { unit: (id: string | null) => string; center: (id: string | null) => string; plate: (id: string | null) => string; doc: (id: string | null) => string; account: (category: string) => string }) {
  const line = (cells: (string | number | null | undefined)[]) => cells.map(csvCell).join(";"), money = (c: number) => (c / 100).toFixed(2).replace(".", ",");
  const sorted = [...rows].sort((a, b) => a.event_key.localeCompare(b.event_key) || a.category.localeCompare(b.category)), total = (r: ClosingRow[]) => r.reduce((n, x) => n + x.cents, 0);
  return `﻿${[
    line(["LAYOUT", p.layout]), line(["EMPRESA", p.org, p.document]), line(["COMPETENCIA", p.month.slice(0, 7)]), line(["CONTROLE", p.sha256]),
    line(["Data", "Natureza", "Conta", "Valor", "Unidade", "Centro de custo", "Placa", "Documento do cliente", "Histórico", "Origem", "Ajuste de mês anterior", "Data estimada"]),
    ...sorted.map((r) => line([r.on_date, CLOSING_CATEGORY[r.category] ?? r.category, p && look.account(r.category), money(r.cents), look.unit(r.unit_id), look.center(r.cost_center_id), look.plate(r.vehicle_id), look.doc(r.client_id), r.label, r.event_key, r.adjustment ? "Sim" : "Não", r.estimated ? "Sim" : "Não"])),
    line(["TOTAL_LINHAS", sorted.length]), line(["TOTAL_VALOR", money(total(sorted))]),
    ...Object.keys(CLOSING_CATEGORY).filter((c) => sorted.some((r) => r.category === c)).map((c) => line(["TOTAL_NATUREZA", CLOSING_CATEGORY[c], money(total(sorted.filter((r) => r.category === c)))])),
  ].join("\r\n")}\r\n`;
}

/* ---------- 29. Economia da plataforma ---------- */

export interface EconOrg { id: string; name: string; status: string; is_internal?: boolean; created_at: string; plan_id: string | null; trial_ends_at: string | null; current_period_end: string | null; price_cents: number | null }
export interface EconInvoice { organization_id: string; plan_id: string; amount_cents: number; status: string; applied: boolean | null; created_at: string; paid_at: string | null }
export interface EconCost { month: string; kind: string; organization_id: string | null; cents: number; source: string }
export const COST_KINDS: Record<string, string> = { storage: "Armazenamento", messages: "Mensagens", ai: "IA", documents: "Documentos", support: "Suporte", gateway: "Tarifa de recebimento", infra: "Servidor e banco", other: "Outros" };
/** Ciclo vendido é de 30 dias. Mês normalizado = 365,25 ÷ 12 ÷ 30 ciclos (1,0146). A conta fica à mostra. */
export const CYCLES_PER_MONTH = 365.25 / 12 / 30;
export function platformEconomics(orgs: EconOrg[], invoices: EconInvoice[], costs: EconCost[], month: string, now = new Date().toISOString()) {
  const real = orgs.filter((o) => !o.is_internal), ids = new Set(real.map((o) => o.id)), inv = invoices.filter((i) => ids.has(i.organization_id)), from = `${month}-01`, [y, m] = month.split("-").map(Number), to = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10), inMonth = (d: string | null) => Boolean(d && d.slice(0, 10) >= from && d.slice(0, 10) < to);
  const paidOnce = new Set(inv.filter((i) => i.status === "paid").map((i) => i.organization_id)), closed = (o: EconOrg) => o.status === "cancelled" || o.status === "suspended";
  const paying = real.filter((o) => !closed(o) && paidOnce.has(o.id) && (o.current_period_end ?? "") > now), trial = real.filter((o) => !closed(o) && !paidOnce.has(o.id) && (o.trial_ends_at ?? "") > now), lost = real.filter((o) => closed(o) || (paidOnce.has(o.id) && (o.current_period_end ?? "") <= now)), ended = real.filter((o) => (o.trial_ends_at ?? "9") <= now);
  const mrr = (list: EconOrg[]) => Math.round(list.reduce((n, o) => n + (o.price_cents ?? 0), 0) * CYCLES_PER_MONTH), sum = (xs: { amount_cents: number }[]) => xs.reduce((n, x) => n + x.amount_cents, 0);
  const received = inv.filter((i) => i.status === "paid" && inMonth(i.paid_at)), monthCosts = costs.filter((c) => c.month.slice(0, 7) === month && (!c.organization_id || ids.has(c.organization_id))), missing = Object.keys(COST_KINDS).filter((k) => k !== "other" && !monthCosts.some((c) => c.kind === k));
  const cost = monthCosts.reduce((n, c) => n + c.cents, 0), receivedCents = sum(received), pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);
  const cohorts = [...new Set(real.map((o) => o.created_at.slice(0, 7)))].sort().map((c) => { const all = real.filter((o) => o.created_at.startsWith(c)); return { cohort: c, started: all.length, converted: all.filter((o) => paidOnce.has(o.id)).length, active: all.filter((o) => paying.includes(o)).length }; });
  return {
    counts: { trial: trial.length, paying: paying.length, lost: lost.length, other: real.length - trial.length - paying.length - lost.length }, contractedMrrCents: mrr(paying), unknownPrice: paying.filter((o) => o.price_cents == null).length,
    invoicedCents: sum(inv.filter((i) => i.status !== "cancelled" && i.status !== "failed" && inMonth(i.created_at))), receivedCents, conversion: pct(ended.filter((o) => paidOnce.has(o.id)).length, ended.length), conversionBase: ended.length,
    churn: pct(lost.filter((o) => paidOnce.has(o.id) && inMonth(o.current_period_end)).length, paying.length + lost.filter((o) => paidOnce.has(o.id) && inMonth(o.current_period_end)).length), costCents: cost, missingCosts: missing.map((k) => COST_KINDS[k]),
    // Margem só fecha com todos os custos informados; antes disso é parcial.
    marginCents: receivedCents - cost, marginComplete: missing.length === 0, cohorts,
    plans: [...new Set(real.map((o) => o.plan_id ?? "sem plano"))].sort().map((p) => { const of = (o: EconOrg) => (o.plan_id ?? "sem plano") === p; return { plan: p, paying: paying.filter(of).length, trial: trial.filter(of).length, mrrCents: mrr(paying.filter(of)), receivedCents: sum(received.filter((i) => i.plan_id === p)), costCents: monthCosts.filter((c) => c.organization_id && of(real.find((o) => o.id === c.organization_id)!)).reduce((n, c) => n + c.cents, 0) }; }),
  };
}
/** Simulação de cota: quantas locadoras passariam do limite. Não altera nada vendido. */
export const quotaSimulation = (usage: { name: string; used: number }[], limit: number, alertPercent = 80) => ({ over: usage.filter((u) => u.used > limit), near: usage.filter((u) => u.used <= limit && u.used >= (limit * alertPercent) / 100) });

/* ---------- 30. Série de combustíveis da ANP ---------- */

export function readFuelSeries(rows: string[][]) {
  const f = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().trim(), at = rows.findIndex((r) => r.some((c) => f(c) === "PRODUTO") && r.some((c) => /MEDI[OA]/.test(f(c)) && /REVENDA/.test(f(c)))), h = (rows[at] ?? []).map(f);
  const find = (re: RegExp) => h.findIndex((c) => re.test(c)), col = { week: find(/^DATA INICIAL|^MES$|^DATA$/), state: find(/^ESTADO|^UF/), city: find(/^MUNICIPIO/), product: find(/^PRODUTO/), unit: find(/^UNIDADE/), average: find(/PRECO MEDIO REVENDA/), samples: find(/POSTOS/) };
  const missing = (["week", "state", "product", "unit", "average"] as const).filter((k) => col[k] < 0);
  if (at < 0 || missing.length) throw new Error(`A planilha não tem o formato esperado da ANP. Faltam as colunas: ${(at < 0 ? ["produto", "preço médio revenda"] : missing).join(", ")}.`);
  let skipped = 0;
  const lines = rows.slice(at + 1).flatMap((r) => { const week = brDate(r[col.week] ?? ""), average = brNumber(r[col.average] ?? ""); if (!week || !average || average <= 0 || !r[col.state]) { skipped++; return []; } return [{ week, state: r[col.state], city: col.city >= 0 ? (r[col.city] ?? "") : "", product: r[col.product], unit: r[col.unit], average: Math.round(average * 1000) / 1000, samples: col.samples >= 0 ? (brNumber(r[col.samples] ?? "") ?? undefined) : undefined }]; });
  return { lines, skipped };
}

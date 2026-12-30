/**
 * Cobranças: periodicidade, datas, multa/juros por atraso e PIX "copia e cola" (BR Code).
 * Puro, sem I/O — testado em scripts/check.ts.
 */
import type { BillingConfig, BillingPeriod, InterestPeriod, PixKeyType, PixSettings, Receipt, Rental } from "@/types";
import { addDays, daysBetween, isValidCPF, newId, parseISODate, toISODate, isValidCNPJ, normalizeCNPJ } from "./utils";
import { receiptBalance } from "./finance";

export const PERIOD_LABEL: Record<BillingPeriod, string> = {
  daily: "Diária",
  weekly: "Semanal",
  biweekly: "Quinzenal",
  monthly: "Mensal",
  quarterly: "Trimestral",
  semiannual: "Semestral",
  annual: "Anual",
};

/** Rótulo de cada parcela ("Semana 3", "Mês 2"...). */
export const PERIOD_UNIT: Record<BillingPeriod, string> = {
  daily: "Dia",
  weekly: "Semana",
  biweekly: "Quinzena",
  monthly: "Mês",
  quarterly: "Trimestre",
  semiannual: "Semestre",
  annual: "Ano",
};

export const INTEREST_LABEL: Record<InterestPeriod, string> = { daily: "ao dia", weekly: "por semana", monthly: "ao mês" };

const MONTHS: Partial<Record<BillingPeriod, number>> = { monthly: 1, quarterly: 3, semiannual: 6, annual: 12 };
const DAYS: Partial<Record<BillingPeriod, number>> = { daily: 1, weekly: 7, biweekly: 15 };

/** Soma meses mantendo o dia; em mês mais curto usa o último dia (31/01 + 1 mês = 28/02). */
export function addMonths(iso: string, months: number, anchorDay = parseISODate(iso).getDate()) {
  const d = parseISODate(iso);
  const target = new Date(d.getFullYear(), d.getMonth() + months, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(anchorDay, last));
  return toISODate(target);
}

/** n-ésima data de cobrança (n = 0 é a primeira), sempre calculada a partir da primeira: sem desvio de fim de mês. */
export const dueAt = (firstDue: string, period: BillingPeriod, n: number) =>
  MONTHS[period] ? addMonths(firstDue, MONTHS[period]! * n) : addDays(firstDue, DAYS[period]! * n);

/**
 * Parcelas de `firstDue` até `until` (inclusive), no máximo 400.
 * Mensais/trimestrais/anuais mantêm o dia do mês da primeira cobrança.
 */
export function buildReceipts(args: { id: string; firstDue: string; until?: string; amount: number; period: BillingPeriod }): Receipt[] {
  const out: Receipt[] = [];
  for (let n = 0; n < 400; n++) {
    const due = dueAt(args.firstDue, args.period, n);
    if (!args.until || due > args.until) break;
    out.push({ id: `${args.id}-r${n + 1}`, dueDate: due, amount: args.amount, paid: false });
  }
  return out;
}

/** Mantém os IDs já referenciados por cobranças; uma nova data nunca herda o ID de outra. */
export function rebuildReceipts(rental: Rental, billing: BillingConfig, today?: string): Receipt[] {
  if (billing.rolling && today) return rebuildRolling(rental, billing, today);
  const excluded = new Set(billing.excludedDates);
  const fixed = rental.receipts.filter((r) => r.paid || r.cancelled || r.proofUrl);
  const preserved = new Set(fixed.map((r) => r.dueDate));
  const existing = new Map(rental.receipts.map((r) => [r.dueDate, r]));
  const open = buildReceipts({ ...billing, id: rental.id })
    .filter((r) => !excluded.has(r.dueDate) && !preserved.has(r.dueDate))
    .map((r) => {
      const prev = existing.get(r.dueDate);
      return prev ? { ...prev, amount: r.amount } : { ...r, id: newId() };
    });
  return [...fixed, ...open].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}

/* ---------- Parcelas uma por vez (billing.rolling) ---------- */

const settled = (r: Receipt) => r.paid || Boolean(r.cancelled);

/**
 * Cria só o que falta para existir UMA parcela em aberto a vencer (mais as que já venceram). Chamar de novo não duplica.
 * Usa a posição na agenda (`n`), não a data: editar o vencimento de uma parcela não faz ela ser cobrada duas vezes.
 * Mesma regra de public.rolling_receipts (banco), que vale para qualquer caminho: painel, Asaas, WhatsApp e agendamento.
 */
export function advanceReceipts(rental: Pick<Rental, "id" | "receipts" | "billing" | "endDate" | "status">, today: string): Receipt[] {
  const b = rental.billing;
  if (!b?.rolling || rental.status === "finished" || rental.status === "cancelled") return rental.receipts;
  const out = [...rental.receipts];
  const taken = new Set(out.map((r) => r.n));
  const ids = new Set(out.map((r) => r.id));
  // Com envio automático, a próxima precisa existir no dia em que o lembrete dela sai (N dias antes).
  const reminder = addDays(today, b.autoSend ? Math.min(30, Math.max(0, b.remindDaysBefore)) : 0);
  const until = [b.until, rental.endDate].filter(Boolean).sort()[0];
  for (let n = 0; n < 4000 && out.length - rental.receipts.length < 400; n++) {
    if (taken.has(n)) continue;
    const dueDate = dueAt(b.firstDue, b.period, n);
    if (until && dueDate > until) break;
    if (b.excludedDates?.includes(dueDate)) continue;
    if (dueDate > reminder && out.some((r) => !settled(r) && r.dueDate >= today)) break;
    const id = `${rental.id}-r${n + 1}`;
    out.push({ id: ids.has(id) ? newId() : id, n, dueDate, amount: b.amount, paid: false });
  }
  return out;
}

/**
 * Edição, ou conversão de locação antiga com a grade inteira: mantém pagas, canceladas, com comprovante e vencidas,
 * e tira as futuras excedentes. A parcela que continua mantém o id (pode já ter cobrança emitida).
 */
function rebuildRolling(rental: Rental, billing: BillingConfig, today: string): Receipt[] {
  const old = billingOf(rental);
  const sameSchedule = old.period === billing.period && old.firstDue === billing.firstDue;
  const all = [...rental.receipts].sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const last = addDays([today, all.at(-1)?.dueDate ?? today].sort()[1], 400);
  const slots: string[] = [];
  for (let n = 0; n < 4000 && (slots.at(-1) ?? "") <= last; n++) slots.push(dueAt(billing.firstDue, billing.period, n));

  // Posição de cada parcela na agenda: a já gravada, a da mesma data ou, se o vencimento foi editado, a livre mais próxima.
  const place = new Map<string, number>();
  const free = (n: number) => n >= 0 && ![...place.values()].includes(n);
  const put = (r: Receipt, n: number) => { if (!place.has(r.id) && free(n)) place.set(r.id, n); };
  if (sameSchedule) for (const r of all) put(r, r.n ?? -1);
  for (const r of all) put(r, slots.indexOf(r.dueDate));
  if (sameSchedule) {
    const gap = (n: number, r: Receipt) => Math.abs(daysBetween(slots[n], r.dueDate));
    for (const r of all) if (!place.has(r.id)) put(r, slots.map((_, n) => n).filter(free).reduce((x, n) => (gap(n, r) < gap(x, r) ? n : x), slots.length - 1));
  }

  const fixed = (r: Receipt) => settled(r) || Boolean(r.proofUrl);
  const amount = (r: Receipt) => (fixed(r) || old.amount === billing.amount ? r.amount : billing.amount);
  const current = (r: Receipt): Receipt => ({ ...r, n: place.get(r.id), amount: amount(r) });
  const kept = all.filter((r) => fixed(r) || (place.has(r.id) && r.dueDate < today && (!billing.until || r.dueDate <= billing.until))).map(current);
  const open = new Map(all.filter((r) => !fixed(r)).map((r) => [place.get(r.id), r]));
  const ids = new Set(kept.map((r) => r.id));
  return advanceReceipts({ ...rental, billing, receipts: kept, endDate: billing.until }, today)
    .map((r) => { const prev = ids.has(r.id) ? undefined : open.get(r.n); return prev ? current(prev) : r; })
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
}

/**
 * Finalizar/cancelar: fecha a data final em aberto e cancela o que ainda não venceu. Vencidas continuam como dívida.
 * Contestada, com parte paga ou com comprovante fica para decisão: não some junto com o encerramento.
 */
export function closeRental(rental: Rental, today: string, cancelFuture = true) {
  const future = cancelFuture ? rental.receipts.filter((r) => !settled(r) && !r.proofUrl && !r.disputed && !r.cash?.length && r.dueDate > today) : [];
  const ids = new Set(future.map((r) => r.id));
  return {
    cancelledIds: [...ids],
    endDate: rental.endDate ?? (rental.startDate > today ? rental.startDate : today),
    receipts: rental.receipts.map((r) => (ids.has(r.id) ? { ...r, cancelled: true, cancelledAt: today, cancelReason: "Locação finalizada" } : r)),
  };
}

/** Tipo de contrato (texto do contrato e escolha do modelo) = periodicidade da cobrança: um campo só na tela. */
export const contractTypeFor = (period: BillingPeriod) => PERIOD_LABEL[period];

/** Regras de cobrança da locação (locações antigas: semanal, sem juros, sem envio automático). */
export function billingOf(rental: Pick<Rental, "billing" | "weeklyRate" | "receipts" | "startDate" | "endDate">): BillingConfig {
  return (
    rental.billing ?? {
      period: "weekly",
      amount: rental.weeklyRate,
      firstDue: rental.receipts[0]?.dueDate ?? rental.startDate,
      until: rental.endDate,
      lateFeePercent: 0,
      interestPercent: 0,
      interestPeriod: "daily",
      graceDays: 0,
      autoSend: false,
      remindDaysBefore: 1,
    }
  );
}

/** Valor atualizado de uma parcela vencida: multa fixa (%) + juros simples por dia/semana/mês de atraso. */
export function lateCharges(amount: number, dueDate: string, today: string, cfg: Pick<BillingConfig, "graceDays" | "lateFeePercent" | "interestPercent" | "interestPeriod">) {
  const days = daysBetween(dueDate, today);
  if (days <= (cfg.graceDays ?? 0)) return { days: Math.max(0, days), fee: 0, interest: 0, total: amount };
  const periods = cfg.interestPeriod === "daily" ? days : cfg.interestPeriod === "weekly" ? Math.floor(days / 7) : Math.floor(days / 30);
  const round = (v: number) => Math.round(v * 100) / 100;
  const fee = round((amount * (cfg.lateFeePercent ?? 0)) / 100);
  const interest = round((amount * (cfg.interestPercent ?? 0) * periods) / 100);
  return { days, fee, interest, total: round(amount + fee + interest) };
}

/* ---------- PIX (BR Code / EMV-MPM, manual do Banco Central) ---------- */

const tlv = (id: string, value: string) => `${id}${String(value.length).padStart(2, "0")}${value}`;

/** CRC16-CCITT (polinômio 0x1021, inicial 0xFFFF), exigido no campo 63 do BR Code. */
export function crc16(payload: string) {
  let crc = 0xffff;
  for (const byte of new TextEncoder().encode(payload)) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

/** Remove acentos e caracteres fora do padrão (nome e cidade do recebedor aceitam só ASCII). */
const ascii = (s: string, max: number) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9 .\-]/g, "")
    .trim()
    .slice(0, max)
    .toUpperCase();

export const PIX_KEY_LABEL: Record<PixKeyType, string> = {
  cpf: "CPF",
  cnpj: "CNPJ",
  phone: "Celular",
  email: "E-mail",
  random: "Chave aleatória",
};

/**
 * Chave no formato exigido pelo Banco Central, conforme o tipo informado pelo admin
 * (celular e CPF têm 11 dígitos: sem o tipo não dá para saber qual é).
 * Retorna null se a chave não for válida para o tipo.
 */
export function normalizePixKey(key: string, type: PixKeyType): string | null {
  const k = key.trim();
  const digits = k.replace(/\D/g, "");
  switch (type) {
    case "cpf":
      return isValidCPF(digits) ? digits : null;
    case "cnpj":
      // Chave numérica já cadastrada continua valendo mesmo com dígito divergente (o banco confere); com letras, exige o dígito certo.
      return isValidCNPJ(k) || (/^\d{14}$/.test(normalizeCNPJ(k)) && !/^(\d)\1{13}$/.test(digits)) ? normalizeCNPJ(k) : null;
    case "phone": {
      const national = digits.startsWith("55") && digits.length >= 12 ? digits.slice(2) : digits;
      return national.length === 10 || national.length === 11 ? `+55${national}` : null;
    }
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(k) && k.length <= 77 ? k.toLowerCase() : null;
    case "random":
      return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(k) ? k.toLowerCase() : null;
  }
}

/**
 * PIX "copia e cola" estático com valor (BR Code, EMV-MPM), lido por qualquer app de banco.
 * Campos: 00 formato · 26 conta PIX (GUI + chave) · 52 categoria · 53 moeda BRL · 54 valor ·
 * 58 país · 59 nome · 60 cidade · 62/05 txid · 63 CRC16. Sem descrição (campo 02): alguns bancos recusam.
 */
export function pixPayload(pix: Pick<PixSettings, "key" | "keyType" | "name" | "city">, amount: number, txid = "***") {
  const key = normalizePixKey(pix.key, pix.keyType);
  if (!key) throw new Error("Chave PIX inválida para o tipo selecionado.");
  const id = txid === "***" ? "***" : txid.replace(/[^A-Za-z0-9]/g, "").slice(0, 25) || "***";
  const body =
    tlv("00", "01") +
    tlv("26", tlv("00", "br.gov.bcb.pix") + tlv("01", key)) +
    tlv("52", "0000") +
    tlv("53", "986") +
    (amount > 0 ? tlv("54", amount.toFixed(2)) : "") +
    tlv("58", "BR") +
    tlv("59", ascii(pix.name, 25) || "LOCAKAR") +
    tlv("60", ascii(pix.city, 15) || "BRASIL") +
    tlv("62", tlv("05", id)) +
    "6304";
  return body + crc16(body);
}

export const isPixReady = (pix?: PixSettings) => Boolean(pix && normalizePixKey(pix.key, pix.keyType) && pix.name.trim() && pix.city.trim());

/** Parcelas que o cron cobra hoje: N dias antes, no dia do vencimento e, atrasadas, todo dia até quitar ou cancelar. */
export function receiptsToCharge(rental: Pick<Rental, "billing" | "weeklyRate" | "receipts" | "startDate" | "endDate" | "status">, today: string) {
  const billing = billingOf(rental);
  if (!billing.autoSend || rental.status === "cancelled" || rental.status === "finished") return [];
  return rental.receipts.filter((r) => {
    if (r.paid || r.cancelled || r.disputed) return false;
    const d = daysBetween(today, r.dueDate);
    return d === billing.remindDaysBefore || d <= 0;
  });
}

/** Chave de idempotência do lembrete: no máximo um envio por parcela por dia (cron reexecutado não duplica). */
export const chargeKey = (receiptId: string, today: string) => `charge:${receiptId}:${today}`;

/**
 * Cobrança de uma parcela no dia: valor atualizado (multa/juros) e PIX copia e cola.
 * Fonte única para e-mail/WhatsApp (lib/server/charge.ts) e para o App do Locatário (/api/tenant).
 */
export function chargeFor(
  rental: Pick<Rental, "id" | "billing" | "weeklyRate" | "receipts" | "startDate" | "endDate">,
  receiptId: string,
  pix: PixSettings,
  today: string,
) {
  const billing = billingOf(rental);
  const index = rental.receipts.findIndex((r) => r.id === receiptId) + 1;
  const receipt = rental.receipts[index - 1];
  if (!receipt) return null;
  const late = !receipt.paid && receipt.dueDate < today;
  const open = receipt.paid || receipt.cancelled ? receipt.amount : receiptBalance(receipt);
  const charges = late ? lateCharges(open, receipt.dueDate, today, billing) : { days: 0, fee: 0, interest: 0, total: open };
  // txid: identifica a parcela no extrato do banco (até 25 caracteres alfanuméricos).
  const txid = `LKR${rental.id.replace(/-/g, "").slice(0, 10)}${String(index).padStart(3, "0")}`.toUpperCase();
  return {
    index,
    label: `${PERIOD_UNIT[billing.period]} ${index}`,
    receipt,
    late,
    ...charges,
    txid,
    code: isPixReady(pix) ? pixPayload(pix, charges.total, txid) : null,
  };
}

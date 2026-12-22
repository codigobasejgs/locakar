// Locação sem data final e parcelas uma por vez, até o dono finalizar.
import assert from "node:assert/strict";
import { advanceReceipts, closeRental, rebuildReceipts, buildReceipts } from "../src/lib/billing";
import { buildContractText, chargesText } from "../src/lib/contract";
import { CONTRACT_VARIABLES } from "../src/lib/contract-variables";
import { receiptsToCharge } from "../src/lib/billing";
import { findConflict } from "../src/lib/reservations";
import { formatPeriod } from "../src/lib/utils";
import type { BillingConfig, Receipt, Rental } from "../src/types";

const billing: BillingConfig = { rolling: true, period: "weekly", amount: 700, firstDue: "2026-12-01", lateFeePercent: 0, interestPercent: 0, interestPeriod: "daily", graceDays: 0, autoSend: false, remindDaysBefore: 1 };
const rental = (over: Partial<Rental> = {}): Rental => ({ id: "r", clientId: "c", vehicleId: "v", contractType: "Semanal", startDate: "2026-12-01", weeklyRate: 700, receipts: [], billing, status: "active", ...over });
const due = (r: Receipt[]) => r.map((x) => x.dueDate.slice(5));
const step = (r: Rental, today: string): Rental => ({ ...r, receipts: advanceReceipts(r, today) });
const patch = (r: Rental, i: number, p: Partial<Receipt>): Rental => ({ ...r, receipts: r.receipts.map((x, k) => (k === i ? { ...x, ...p } : x)) });

// ---------- Uma por vez ----------
let r = step(rental(), "2026-12-01");
assert.deepEqual([due(r.receipts), r.receipts[0].id, r.receipts[0].n], [["12-01"], "r-r1", 0], "nasce só a primeira");
assert.deepEqual(step(r, "2026-12-01").receipts, r.receipts, "repetir não duplica");
r = step(r, "2026-12-02");
assert.deepEqual(due(r.receipts), ["12-01", "12-08"], "venceu sem pagar: a próxima nasce e a vencida continua");
r = step(patch(r, 1, { paid: true }), "2026-12-03");
assert.deepEqual(due(r.receipts), ["12-01", "12-08", "12-15"], "paga adiantado: nasce a próxima");
r = step(patch(r, 2, { cancelled: true }), "2026-12-03");
assert.deepEqual(due(r.receipts).at(-1), "12-22", "semana cancelada: segue para a próxima");
assert.deepEqual(due(step(rental(), "2027-01-06").receipts), ["12-01", "12-08", "12-15", "12-22", "12-29", "01-05", "01-12"], "atraso no agendamento recupera todas as vencidas");
// Editar o vencimento não cobra a mesma semana de novo.
r = step(rental(), "2026-12-01");
for (const moved of ["2026-11-30", "2026-12-03"]) assert.deepEqual(due(step(patch(r, 0, { dueDate: moved, paid: true }), "2026-12-04").receipts), [moved.slice(5), "12-08"], moved);
// Excluída não volta.
assert.deepEqual(due(advanceReceipts(rental({ billing: { ...billing, excludedDates: ["2026-12-01"] } }), "2026-12-01")), ["12-08"]);
// Lembrete N dias antes: a parcela já existe no dia do lembrete, não antes.
const auto = (d: number) => rental({ billing: { ...billing, autoSend: true, remindDaysBefore: d } });
assert.deepEqual(due(advanceReceipts(auto(1), "2026-12-01")), ["12-01"], "ao criar, só uma");
assert.deepEqual([due(advanceReceipts(auto(7), "2026-11-30")), due(advanceReceipts(auto(7), "2026-12-01"))], [["12-01"], ["12-01", "12-08"]]);
assert.deepEqual(due(advanceReceipts(rental({ billing: { ...billing, period: "daily", autoSend: true } }), "2026-12-01")), ["12-01", "12-02"]);
// Fim do mês e id já usado.
assert.deepEqual(due(advanceReceipts(rental({ billing: { ...billing, period: "monthly", firstDue: "2027-01-31" } }), "2027-04-01")), ["01-31", "02-28", "03-31", "04-30"]);
assert.equal(new Set(advanceReceipts(rental({ receipts: [{ id: "r-r1", dueDate: "2026-11-01", amount: 1, paid: true }] }), "2026-12-01").map((x) => x.id)).size, 2);

// ---------- Fim ----------
const until = rental({ endDate: "2026-12-10", billing: { ...billing, until: "2026-12-10" } });
assert.deepEqual(due(advanceReceipts(until, "2027-03-01")), ["12-01", "12-08"], "com data final, para nela");
for (const status of ["finished", "cancelled"] as const) assert.equal(advanceReceipts(rental({ status }), "2027-03-01").length, 0, status);
assert.equal(advanceReceipts(rental({ billing: { ...billing, rolling: undefined } }), "2027-03-01").length, 0, "locação antiga não muda sozinha");
r = step(rental(), "2026-12-09");
let c = closeRental(r, "2026-12-09");
assert.deepEqual([c.endDate, c.cancelledIds, c.receipts.map((x) => Boolean(x.cancelled))], ["2026-12-09", ["r-r3"], [false, false, true]], "finalizar: vencidas ficam, futura cancela");
assert.equal(closeRental(r, "2026-12-09", false).cancelledIds.length, 0);
assert.equal(closeRental(rental({ endDate: "2027-01-01" }), "2026-12-09").endDate, "2027-01-01");
assert.equal(closeRental(rental({ startDate: "2027-01-01" }), "2026-12-09").endDate, "2027-01-01", "nunca antes do início");
c = closeRental(patch(r, 2, { proofUrl: "x" }), "2026-12-09");
assert.equal(c.cancelledIds.length, 0, "com comprovante não cancela sozinha");

// ---------- Conversão de locação antiga (grade inteira) ----------
const legacy = buildReceipts({ id: "r", firstDue: "2026-12-01", until: "2027-11-30", amount: 700, period: "weekly" });
assert.equal(legacy.length, 53);
legacy[0] = { ...legacy[0], paid: true, amountPaid: 710 };
legacy[1] = { ...legacy[1], paid: true, dueDate: "2026-12-10" }; // vencimento editado
legacy[4] = { ...legacy[4], paid: true }; // paga adiantado
const old = rental({ endDate: "2027-11-30", billing: { ...billing, rolling: undefined, until: "2027-11-30" }, receipts: legacy });
const conv = rebuildReceipts(old, billing, "2026-12-17");
assert.deepEqual(due(conv), ["12-01", "12-10", "12-15", "12-22", "12-29"], "pagas, vencida e a próxima; 48 futuras saem");
assert.deepEqual(conv.map((x) => x.id), ["r-r1", "r-r2", "r-r3", "r-r4", "r-r5"], "ids preservados");
assert.equal(conv[0].amountPaid, 710);
const converted = rental({ receipts: conv });
assert.deepEqual(advanceReceipts(converted, "2026-12-17"), conv, "conversão já está no estado final");
assert.deepEqual(due(advanceReceipts({ ...converted, receipts: conv.map((x) => ({ ...x, paid: true })) }, "2026-12-23")).at(-1), "01-05", "pula a já paga adiantado");
assert.deepEqual(rebuildReceipts(converted, { ...billing, amount: 800 }, "2026-12-17").map((x) => x.amount), [700, 700, 800, 800, 700], "novo valor só nas em aberto");
const untouched = { ...old, receipts: buildReceipts({ id: "r", firstDue: "2026-12-01", until: "2027-11-30", amount: 700, period: "weekly" }) };
assert.deepEqual(rebuildReceipts(untouched, { ...old.billing!, amount: 800 }).map((x) => x.amount), Array(53).fill(800), "sem converter, a grade antiga continua inteira");
const moved = rebuildReceipts(converted, { ...billing, firstDue: "2026-12-04" }, "2026-12-17");
assert.ok(["12-01", "12-10", "12-29"].every((d) => due(moved).includes(d)) && due(moved).includes("12-18"), "trocar a primeira cobrança mantém as pagas");

// ---------- Período aberto ocupa o veículo ----------
const open = [{ id: "a", vehicleId: "v", startDate: "2026-12-01", status: "active" }];
assert.ok(findConflict(open, { vehicleId: "v", startDate: "2030-01-01", endDate: "2030-01-05" }));
assert.ok(!findConflict(open, { vehicleId: "v", startDate: "2026-11-01", endDate: "2026-11-30" }));
assert.ok(findConflict([{ id: "b", vehicleId: "v", startDate: "2027-01-01", endDate: "2027-01-05" }], { vehicleId: "v", startDate: "2026-12-01" }));
assert.equal(formatPeriod("2026-12-01"), "desde 01/12/2026, sem data final");

// ---------- Contrato e cobrança automática ----------
const text = buildContractText({ rental: rental(), client: { name: "Maria", cpf: "52998224725", phone: "11" } as never, vehicle: { name: "Mobi", plate: "ABC1D23", year: 2024 } as never, company: { contractTerms: "" } as never, issuedAt: new Date() });
assert.match(text, /Término: prazo indeterminado, até a finalização da locação/);
assert.match(text, /Cobranças: a partir de 01\/12\/2026, até a finalização/);
assert.ok(!/undefined|NaN|Quantidade de diárias/.test(text));
assert.equal(chargesText(until), "01/12/2026 a 10/12/2026 (2 parcela(s))");
const format = CONTRACT_VARIABLES["rental.endDate"].formatter!;
assert.deepEqual([format("2026-12-10"), format("prazo indeterminado")], ["10/12/2026", "prazo indeterminado"]);
for (const d of ["2026-11-30", "2026-12-07", "2026-12-14"]) assert.ok(receiptsToCharge(step(auto(1), d), d).some((x) => x.dueDate > d), `lembrete da véspera sai em ${d}`);
console.log("✓ rolling-receipts: uma por vez, atraso, edição, exclusão, fim, finalização, conversão e conflito");

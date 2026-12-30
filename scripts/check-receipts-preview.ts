/** 49 parcelas vincendas de locação finalizada: fixture sintética, prévia sem escrita, encerramento repetido e efeito em caixa e relatórios. */
import assert from "node:assert/strict";
import { buildAlerts, dashboardExecutiveTotals } from "../src/lib/analytics";
import { closeRental, receiptsToCharge } from "../src/lib/billing";
import { DEFAULT_SETTINGS } from "../src/lib/constants";
import { cashFlow, dueFlow, financeSummary } from "../src/lib/finance";
import { previewReceipts, type ReceiptLink } from "../src/lib/receipts-preview";
import type { Collections } from "../src/repositories/types";
import type { Receipt, Rental } from "../src/types";
import { addDays } from "../src/lib/utils";

const END = "2026-12-20", TODAY = "2026-12-29", rc = (id: string, dueDate: string, extra: Partial<Receipt> = {}): Receipt => ({ id, dueDate, amount: 650, paid: false, ...extra });
// 3 pagas, 2 vencidas antes do fim, 49 que venceriam depois do fim do contrato.
const future = Array.from({ length: 49 }, (_, i) => rc(`f${i + 1}`, addDays(END, 7 * (i + 1))));
const rental = { id: "sintetica", clientId: "c", vehicleId: "v", startDate: "2026-11-01", endDate: END, status: "finished", weeklyRate: 650, contractType: "Semanal", receipts: [rc("p1", "2026-11-08", { paid: true, paidAt: "2026-11-08", amountPaid: 650 }), rc("p2", "2026-11-15", { paid: true, paidAt: "2026-11-15", amountPaid: 663 }), rc("p3", "2026-11-22", { paid: true, paidAt: "2026-11-22", amountPaid: 650 }), rc("d1", "2026-12-06"), rc("d2", "2026-12-13"), ...future], billing: { period: "weekly", amount: 650, firstDue: "2026-11-08", until: END, lateFeePercent: 2, interestPercent: 1, interestPeriod: "daily", graceDays: 0, autoSend: true, remindDaysBefore: 1 } } as unknown as Rental;
const frozen = JSON.stringify(rental), by = (r: ReturnType<typeof previewReceipts>) => Object.fromEntries(r.rows.map((x) => [x.state, [x.count, x.cents]]));

// ---------- Prévia limpa ----------
let p = previewReceipts(rental, [], TODAY);
assert.deepEqual(by(p), { prevista: [49, 49 * 65000], vencida: [2, 130000], paga: [3, 196300] }); assert.equal(p.afterEnd, 49); assert.equal(p.openCount, 51); assert.equal(p.reviewCount, 0);
assert.equal(p.cutoff, END, "o corte é o fim do contrato: parcela que venceria em 27/12 é previsão, não dívida");
// ---------- Com vínculos: nada some no total e o que exige decisão é apontado ----------
const mixed: Rental = { ...rental, receipts: rental.receipts.map((r) => r.id === "f1" ? { ...r, disputed: true } : r.id === "f2" ? { ...r, cash: [{ id: "m", at: "2026-12-18", amount: 200, kind: "payment" }] } : r.id === "f3" ? { ...r, proofUrl: "x" } : r.id === "f9" ? { ...r, amount: undefined as unknown as number } : r) };
const links: ReceiptLink[] = [{ receipt_id: "f4", status: "link_created", provider: "asaas" }, { receipt_id: "f5", status: "started" }, { receipt_id: "f6", status: "scheduled" }, { receipt_id: "f7", status: "paid" }, { receipt_id: "f8", status: "cancelled" }];
p = previewReceipts(mixed, links, TODAY);
assert.deepEqual(by(p), { prevista: [42, 41 * 65000], vencida: [2, 130000], emitida: [1, 65000], sem_confirmacao: [2, 130000], agendada: [1, 65000], comprovante: [1, 65000], contestada: [1, 65000], parcial: [1, 45000], paga: [3, 196300] });
assert.equal(p.rows.find((r) => r.state === "prevista")!.unknown, 1, "valor desconhecido continua desconhecido, fora do total"); assert.equal(p.reviewCount, 7); assert.equal(p.rows.filter((r) => r.state !== "paga").reduce((n, r) => n + r.count, 0), 51);
assert.equal(JSON.stringify(rental), frozen, "a prévia não altera a locação");

// ---------- Encerramento futuro do software: cancela só previsão, uma vez ----------
const live: Rental = { ...mixed, status: "active", endDate: undefined as unknown as string }, closed = closeRental(live, END), again = closeRental({ ...live, ...closed, status: "finished" }, END);
assert.equal(closed.cancelledIds.length, 46, "contestada, parte paga e com comprovante ficam para decisão"); assert.deepEqual(again.cancelledIds, [], "repetir não muda nada"); assert.equal(again.endDate, END);
assert.deepEqual(closed.receipts.filter((r) => r.paid), live.receipts.filter((r) => r.paid)); assert.ok(closed.receipts.filter((r) => ["d1", "d2"].includes(r.id)).every((r) => !r.cancelled), "vencida continua devida");
assert.equal(closeRental(live, END, false).cancelledIds.length, 0, "sem marcar a opção, nada é cancelado");

// ---------- Caixa e relatórios ----------
const base = { vehicles: [{ id: "v", status: "available", purchaseValue: 0, plate: "SIN0A00", name: "S" }], clients: [{ id: "c", name: "Cliente sintético" }], reservations: [], expenses: [], maintenance: [], fines: [], notes: [], contracts: [], emails: [] }, books = (r: Rental) => ({ ...base, rentals: [r] }) as unknown as Collections, before = books(rental), after = books({ ...rental, receipts: closeRental({ ...rental, status: "active" }, END).receipts });
assert.equal(financeSummary(before).receitas, 1963); assert.equal(financeSummary(after).receitas, 1963, "caixa não muda ao cancelar previsão"); assert.equal(cashFlow(after).length, 3);
assert.equal(dueFlow(before, addDays(END, 1)).length, 49, "enquanto abertas, entram na previsão"); assert.equal(dueFlow(after, addDays(END, 1)).length, 0);
const t = dashboardExecutiveTotals(before, TODAY); assert.ok(t.locacoesAVencer > 0 && t.valoresEmAtraso > 0); assert.equal(dashboardExecutiveTotals(after, TODAY).locacoesAVencer, 0);
assert.deepEqual(receiptsToCharge(rental, addDays(END, 7)), [], "locação finalizada não gera cobrança automática"); assert.ok(buildAlerts(before, DEFAULT_SETTINGS, "2027-03-01").length >= buildAlerts(after, DEFAULT_SETTINGS, "2027-03-01").length);
console.log("✓ 49 parcelas (fixture sintética): prévia sem escrita, vínculos, encerramento repetido, caixa e previsão");

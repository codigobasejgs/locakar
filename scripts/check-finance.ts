/** Item 04: vencimento × caixa, parciais, encargos, estorno, oficina sem dupla contagem e superfícies conciliadas. */
import assert from "node:assert";
import { dashboardExecutiveTotals, expensesByCategory, financeTotals, monthlySeries, rentalReceived, toCSV, vehicle360 } from "../src/lib/analytics";
import { cashFlow, dueFlow, financeSummary, finesWithoutPayer, payPartially, possibleDoubleCosts, receiptBalance, refundReceipt, settleReceipt, undoSettlement } from "../src/lib/finance";
import { chargeFor } from "../src/lib/billing";
import { costByVehicle } from "../src/lib/fleet-rules";
import type { Collections } from "../src/repositories/types";
import type { Receipt, Rental } from "../src/types";

const books = (rentals: Partial<Rental>[], extra: Partial<Collections> = {}) =>
  ({ vehicles: [{ id: "v1", name: "Carro", plate: "ABC1D23", status: "available" }], clients: [], reservations: [], expenses: [], maintenance: [], fines: [], notes: [], contracts: [], emails: [], ...extra, rentals: rentals.map((r, i) => ({ id: `r${i}`, clientId: "c1", vehicleId: "v1", contractType: "Semanal", startDate: "2026-11-01", weeklyRate: 650, status: "active", receipts: [], ...r })) }) as unknown as Collections;
const receipt = (r: Partial<Receipt>): Receipt => ({ id: "p1", dueDate: "2026-11-30", amount: 650, paid: false, ...r });
const NOV = ["2026-11-01", "2026-11-30"] as const, DEZ = ["2026-12-01", "2026-12-31"] as const;

// Caso do aceite: R$ 650 vencem em 30/11 e R$ 663 são liquidados em 02/12
const paid = settleReceipt(receipt({}), { amount: 663, at: "2026-12-02", method: "PIX" });
assert.equal(paid.cash, undefined, "baixa simples mantém o formato antigo");
const base = books([{ receipts: [paid] }]);
const nov = financeSummary(base, ...NOV), dez = financeSummary(base, ...DEZ);
assert.deepEqual([nov.previsto, nov.receitas], [650, 0]);
assert.deepEqual([dez.previsto, dez.receitas, dez.encargos, dez.descontos], [0, 663, 13, 0]);

/** Todas as superfícies contam a mesma história no mesmo período. */
function conciliar(d: Collections, from: string, to: string, label: string) {
  const s = financeSummary(d, from, to), month = from.slice(0, 7);
  const exec = dashboardExecutiveTotals(d, "2026-12-28", from, to), fin = financeTotals(d, "2026-12-28", from, to);
  const [serie] = monthlySeries(d, [month]);
  assert.deepEqual([exec.faturamentoRecebido, fin.receitas, serie.receitas], [s.receitas, s.receitas, s.receitas], `${label}: receitas`);
  assert.deepEqual([exec.previsto, fin.previsto, serie.previsto], [s.previsto, s.previsto, s.previsto], `${label}: previsto`);
  assert.deepEqual([exec.despesasTotal, fin.despesas, serie.despesas], [s.despesas, s.despesas, s.despesas], `${label}: despesas`);
  assert.deepEqual([exec.lucroLiquido, fin.saldo, serie.saldo], [s.saldo, s.saldo, s.saldo], `${label}: saldo`);
  const cat = expensesByCategory(d, from, to).reduce((a, c) => a + Math.round(c.value * 100), 0);
  assert.equal(cat, Math.round(s.despesas * 100), `${label}: categorias somam as despesas`);
  const v = d.vehicles.map((x) => vehicle360(x, d, "2026-12-28", from, to));
  assert.equal(Math.round(v.reduce((a, x) => a + x.faturamento, 0) * 100), Math.round(s.receitas * 100), `${label}: veículos`);
  const report = cashFlow({ rentals: d.rentals, expenses: [], maintenance: [], fines: [] }, from, to).reduce((a, x) => a + Math.round(x.amount * 100), 0);
  assert.equal(report, Math.round(s.receitas * 100), `${label}: relatório e exportação`);
}
conciliar(base, ...NOV, "novembro");
conciliar(base, ...DEZ, "dezembro");

// Estorno posterior: a entrada fica em dezembro, a saída em janeiro, e a parcela volta a ficar em aberto
const refunded = refundReceipt(paid, { at: "2027-01-05", ref: "pay_1", note: "Estornado" });
assert.equal(refundReceipt(refunded, { at: "2027-01-06", ref: "pay_1" }), refunded, "o mesmo aviso não estorna duas vezes");
const est = books([{ receipts: [refunded] }]);
assert.equal(financeSummary(est, ...DEZ).receitas, 663);
assert.deepEqual([financeSummary(est, "2027-01-01", "2027-01-31").estornos, financeSummary(est, "2027-01-01", "2027-01-31").receitas], [663, -663]);
assert.equal(rentalReceived(est.rentals[0]), 0);
assert.equal(receiptBalance(refunded), 650);
conciliar(est, "2027-01-01", "2027-01-31", "janeiro com estorno");
// Paga de novo depois do estorno: três movimentos, líquido correto
const again = settleReceipt(refunded, { amount: 650, at: "2027-01-10", method: "PIX" });
assert.deepEqual([again.amountPaid, again.cash!.length, receiptBalance(again)], [650, 3, 0]);
assert.equal(financeSummary(books([{ receipts: [again] }]), "2027-01-01", "2027-01-31").receitas, -13);
// Versão antiga do sistema baixou de novo sem conhecer o histórico
assert.equal(rentalReceived(books([{ receipts: [{ ...refunded, paid: true, paidAt: "2027-01-10", amountPaid: 650 }] }]).rentals[0]), 650);

// Pagamento parcial em dois meses
const part = payPartially(receipt({}), { amount: 200, at: "2026-11-30" });
assert.deepEqual([part.paid, receiptBalance(part)], [false, 450]);
const done = payPartially(part, { amount: 450, at: "2026-12-05" });
assert.deepEqual([done.paid, done.amountPaid, receiptBalance(done)], [true, 650, 0]);
const parc = books([{ receipts: [done] }]);
assert.deepEqual([financeSummary(parc, ...NOV).receitas, financeSummary(parc, ...DEZ).receitas], [200, 450]);
conciliar(parc, ...DEZ, "parcial");
assert.equal(receiptBalance(undoSettlement(done)), 450, "desfazer engano remove só a última entrada");
assert.equal(undoSettlement(paid).cash, undefined);
// A cobrança enviada ao locatário usa o que falta
const pix = { key: "a@b.co", keyType: "email", name: "L", city: "SP" } as never;
assert.equal(chargeFor({ ...parc.rentals[0], receipts: [part] }, "p1", pix, "2026-11-30")!.total, 450);

// Desconto combinado
assert.equal(financeSummary(books([{ receipts: [settleReceipt(receipt({}), { amount: 600, at: "2026-12-02" })] }]), ...DEZ).descontos, 50);

// Oficina: nota ligada conta uma vez; sem ligação o sistema avisa, não apaga
const oil = { id: "m1", date: "2026-12-10", vehicleId: "v1", description: "Troca de óleo", amount: 300, status: "done" as const };
const bill = { id: "e1", date: "2026-12-11", description: "Oficina", vehicleId: "v1", amount: 300, paid: true, category: "maintenance" as const };
const dup = books([], { maintenance: [oil], expenses: [bill] } as never);
assert.equal(financeSummary(dup, ...DEZ).despesas, 600);
assert.equal(possibleDoubleCosts(dup).length, 1);
const link = books([], { maintenance: [oil], expenses: [{ ...bill, maintenanceId: "m1" }] } as never);
assert.equal(financeSummary(link, ...DEZ).despesas, 300);
assert.equal(possibleDoubleCosts(link).length, 0);
assert.equal(costByVehicle(link)[0].total, 300);
conciliar(link, ...DEZ, "oficina");
// Nota ligada mas ainda não paga: o serviço concluído continua contando (uma vez)
assert.equal(financeSummary(books([], { maintenance: [oil], expenses: [{ ...bill, paid: false, maintenanceId: "m1" }] } as never), ...DEZ).despesas, 300);

// Multas: só a paga pela locadora é despesa; sem pagador fica pendente e visível
const fine = { id: "f1", vehicleId: "v1", noticeNumber: "A1", infractionDate: "2026-11-01", description: "x", dueDate: "2026-12-20", amount: 130, amountPaid: 104, paymentDate: "2026-12-15", status: "paid" as const };
assert.equal(financeSummary(books([], { fines: [fine] } as never), ...DEZ).despesas, 0);
assert.equal(finesWithoutPayer({ fines: [fine] }, ...DEZ).length, 1);
assert.equal(financeSummary(books([], { fines: [{ ...fine, paidBy: "company" }] } as never), ...DEZ).despesas, 104);
assert.equal(financeSummary(books([], { fines: [{ ...fine, paidBy: "client" }] } as never), ...DEZ).despesas, 0);

// Legado sem data de pagamento: entra pelo vencimento e avisa que é estimativa
const legacy = financeSummary(books([{ receipts: [receipt({ paid: true })] }]), ...NOV);
assert.deepEqual([legacy.receitas, legacy.estimados, legacy.valorEstimado], [650, 1, 650]);

// Caução não é receita; cancelada mantém o que já entrou e sai do previsto
assert.equal(financeSummary(books([{ deposit: 1000 }])).receitas, 0);
const canc = books([{ status: "cancelled", receipts: [paid, receipt({ id: "p2" })] }]);
assert.deepEqual([financeSummary(canc, ...DEZ).receitas, dueFlow(canc, ...NOV).length], [663, 1]);

// Centavos: 0,1 + 0,2
assert.equal(financeSummary(books([{ receipts: [settleReceipt(receipt({ id: "a", amount: 0.1 }), { amount: 0.1, at: "2026-12-01" }), settleReceipt(receipt({ id: "b", amount: 0.2 }), { amount: 0.2, at: "2026-12-01" })] }]), ...DEZ).receitas, 0.3);

// Ocupação: 10 não vendidos, 6 alugados, 1 reservado, 1 oficina, 2 livres (vendido fora da conta)
const st = [...Array(6).fill("rented"), "reserved", "maintenance", "available", "available", "sold"];
const fleet = books(st.slice(0, 6).map((_, i) => ({ id: `r${i}`, vehicleId: `v${i}` })), { vehicles: st.map((status, i) => ({ id: `v${i}`, status, name: "x", plate: "x" })) } as never);
const o = dashboardExecutiveTotals(fleet, "2026-12-28");
assert.deepEqual([o.fleetTotal, o.occupancyRate, o.committedRate], [10, 60, 70]);

// Exportação: fórmula vira texto, número e zeros à esquerda preservados
assert.equal(toCSV(["a"], [["=1+1"], ["@x"], [1234.5], ["00123"], ['a"b'], [undefined], [-5]]), '"a"\r\n"\'=1+1"\r\n"\'@x"\r\n"1234,5"\r\n"00123"\r\n"a""b"\r\n""\r\n"-5"');

console.log("✓ motor financeiro ok");

import assert from "node:assert/strict";
import { pendingPlaceholders } from "../src/lib/contract-review";
import { nextActions } from "../src/lib/next-actions";

// Fila "Próximas ações": prazo, valor, ordem, contestação fora da cobrança e reserva em risco.
const today = "2026-12-28", rc = (id: string, dueDate: string, extra = {}) => ({ id, dueDate, amount: 100, paid: false, ...extra });
const rental = (id: string, vehicleId: string, clientId: string, extra = {}) => ({ id, vehicleId, clientId, startDate: "2026-12-01", status: "active", weeklyRate: 100, receipts: [], ...extra });
const data = {
  clients: ["ana", "bia", "caio"].map((id) => ({ id, name: id })), vehicles: ["v1", "v2", "v3"].map((id) => ({ id, name: id, plate: id.toUpperCase(), status: id === "v3" ? "maintenance" : "available" })),
  rentals: [
    rental("r1", "v1", "ana", { endDate: "2026-12-27", endTime: "10:00", receipts: [rc("a", "2026-12-20"), rc("b", "2026-12-21", { disputed: true }), rc("c", "2027-01-05")] }),
    rental("r2", "v2", "bia", { endDate: "2027-02-01", receipts: [rc("d", "2026-12-28", { proofUrl: "x" })] }),
    rental("r3", "v2", "bia", { status: "completed", endDate: "2026-12-01" }),
  ],
  reservations: [{ id: "b1", vehicleId: "v1", clientId: "caio", startDate: "2026-12-28", startTime: "14:00", endDate: "2026-12-30", status: "confirmed" }, { id: "b2", vehicleId: "v3", clientId: "caio", startDate: "2026-12-30", endDate: "2026-12-31", status: "pending" }, { id: "b3", vehicleId: "v3", clientId: "caio", startDate: "2027-03-30", endDate: "2027-03-31", status: "pending" }],
  fines: [{ id: "f1", vehicleId: "v1", noticeNumber: "A1", status: "identify", driverIdDeadline: "2026-12-30", amount: 130.16 }, { id: "f2", vehicleId: "v1", noticeNumber: "A2", status: "paid", driverIdDeadline: "2026-12-30", amount: 1 }],
};
const list = nextActions(data as never, today), ids = list.map((a) => a.id);
assert.deepEqual([...ids].sort(), ["fine-f1", "late-r1", "proof-r2", "return-r1", "risk-b1", "risk-b2"]);
assert.equal(ids[0], "late-r1", "atraso mais antigo primeiro");
assert.ok(list.findIndex((a) => a.tone !== "danger") > list.findLastIndex((a) => a.tone === "danger") - 1, "urgente antes");
const late = list.find((a) => a.id === "late-r1")!;
assert.ok(late.cents! >= 10_000 && late.cents! < 20_000, "parcela contestada não entra na soma"); assert.match(late.title, /^1 parcela em atraso/);
assert.match(list.find((a) => a.id === "risk-b1")!.detail, /está com ana/); assert.match(list.find((a) => a.id === "risk-b2")!.detail, /oficina/);
assert.equal(list.find((a) => a.id === "fine-f1")!.cents, 13_016);

// Linha de assinatura não é campo vazio; lacuna de verdade é.
assert.deepEqual(pendingPlaceholders("Locador: ____________\n______________________\nTestemunha 1 ________"), []);
assert.deepEqual(pendingPlaceholders("CNH: ________\nPlaca {{placa}}"), ["________", "placa"]);
console.log("✓ próximas ações e campos pendentes ok");

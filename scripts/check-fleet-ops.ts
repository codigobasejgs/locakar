/** Fatia 1 Zona Sul (regras puras, dados fictícios): multa com prazo contratual e manutenção com próxima previsão. */
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS } from "../src/lib/constants";
import { costByVehicle, fineContractDeadline, fineSettings, fineStage, nextMaintenanceDate, supersededMaintenance } from "../src/lib/fleet-rules";
import { buildNotices, dueForClient } from "../src/lib/notifications";
import type { Collections } from "../src/repositories/types";
import type { Fine, Maintenance } from "../src/types";

const S = fineSettings(DEFAULT_SETTINGS);
assert.deepEqual(S, { due: 7, remind: 5 }, "padrão Zona Sul: 7 dias, lembrete no 5º");
assert.deepEqual(fineSettings({ fineDueDays: 3, fineReminderDay: 9 }), { due: 3, remind: 3 }, "lembrete nunca depois do prazo");
assert.equal(fineContractDeadline("2026-12-10", 7), "2026-12-17");

// ---------- Multa: etapas pelo dia ----------
const fine = (o: Partial<Fine> = {}) => ({ status: "pending", noticeDate: "2026-12-10", ...o }) as Fine;
assert.equal(fineStage(fine(), "2026-12-14", S), "none", "dia 4: ainda nada");
assert.equal(fineStage(fine(), "2026-12-15", S), "reminder", "dia 5: lembrete");
assert.equal(fineStage(fine(), "2026-12-16", S), "reminder", "dia 6: ainda lembrete (mesma chave, não repete)");
assert.equal(fineStage(fine(), "2026-12-17", S), "deadline", "dia 7: aviso de quebra contratual");
assert.equal(fineStage(fine(), "2026-12-18", S), "late", "depois do prazo: continua lembrando");
assert.equal(fineStage(fine({ status: "paid" }), "2026-12-17", S), "none", "paga encerra a cobrança");
assert.equal(fineStage(fine({ status: "contested" }), "2026-12-17", S), "none");
assert.equal(fineStage(fine({ noticeDate: undefined }), "2026-12-17", S), "none", "multa antiga sem notificação segue o fluxo antigo");
assert.equal(fineStage(fine({ contractDeadline: "2026-12-20" }), "2026-12-18", S), "reminder", "prazo salvo prevalece (editado pela locadora)");

// ---------- Manutenção: próxima data e substituição ----------
const m = (o: Partial<Maintenance>) => ({ id: "m", vehicleId: "v1", date: "2026-12-10", description: "x", status: "done", ...o }) as Maintenance;
assert.equal(nextMaintenanceDate(m({ nextIntervalDays: 45 })), "2027-01-24", "óleo hoje + 45 dias");
assert.equal(nextMaintenanceDate(m({ nextDate: "2027-02-01", nextIntervalDays: 45 })), "2027-02-01", "data salva prevalece");
assert.equal(nextMaintenanceDate(m({})), undefined);
const oldOil = m({ id: "a", type: "oil", date: "2026-10-01" });
const newOil = m({ id: "b", type: "oil", date: "2026-11-15" });
assert.equal(supersededMaintenance(oldOil, [oldOil, newOil]), true, "troca de óleo mais nova substitui a antiga");
assert.equal(supersededMaintenance(newOil, [oldOil, newOil]), false);
assert.equal(supersededMaintenance(m({ id: "c", type: "other" }), [m({ id: "d", type: "other", date: "2027-01-01" })]), false, "'outra' nunca se substitui");

// ---------- Lembretes automáticos (buildNotices) ----------
const base = { vehicles: [], clients: [], rentals: [], reservations: [], expenses: [], maintenance: [], fines: [], notes: [], contracts: [], emails: [] } as unknown as Collections;
const data = {
  ...base,
  clients: [{ id: "c1", code: 1, name: "Motorista Teste", phone: "(11) 90000-0000", cpf: "" }],
  vehicles: [{ id: "v1", plate: "ABC1D23", status: "rented", ipvaStatus: "paid", licensingStatus: "paid" }],
  rentals: [{ id: "r1", clientId: "c1", vehicleId: "v1", startDate: "2026-11-01", endDate: "2027-06-01", weeklyRate: 700, status: "active", receipts: [] }],
  fines: [{ id: "f1", clientId: "c1", vehicleId: "v1", noticeNumber: "AUTO-9", description: "Excesso de velocidade", infractionDate: "2026-12-01", dueDate: "2027-01-30", amount: 195.23, status: "pending", noticeDate: "2026-12-10" }],
  maintenance: [{ id: "m1", vehicleId: "v1", date: "2026-12-10", description: "Troca de óleo", type: "oil", status: "done", currentKm: 52000, nextIntervalDays: 45 }],
} as unknown as Collections;
const at = (today: string) => buildNotices(data, DEFAULT_SETTINGS, today);
const fineAt = (today: string) => at(today).filter((n) => n.group === "fine");

assert.equal(fineAt("2026-12-14").length, 0, "antes do 5º dia: sem aviso (nem o genérico de vencimento)");
const d5 = fineAt("2026-12-15");
assert.equal(d5.length, 1);
assert.equal(d5[0].key, "fine-reminder:f1");
assert.equal(d5[0].clientId, "c1");
assert.match(d5[0].clientText!, /termina em 17\/12\/2026/);
assert.equal(d5[0].urgent, false);
const d7 = fineAt("2026-12-17")[0];
assert.equal(d7.key, "fine-deadline:f1");
assert.equal(d7.urgent, true);
assert.match(d7.clientText!, /recolhimento do veículo por quebra contratual/);
assert.match(d7.adminText, /termina hoje/, "locadora também é avisada");
const late = fineAt("2026-12-18")[0];
assert.match(late.key, /^fine-late:f1:0$/);
assert.notEqual(fineAt("2026-12-21")[0].key, late.key, "depois do prazo: nova chave a cada 3 dias (volta a lembrar)");
// Já enviado: não repete dentro do mesmo bloco.
assert.equal(dueForClient(fineAt("2026-12-16"), new Set(["fine-reminder:f1"])).length, 0, "dia 6 não reenvia o lembrete do dia 5");
// Paga: some.
const paid = buildNotices({ ...data, fines: [{ ...data.fines[0], status: "paid" }] }, DEFAULT_SETTINGS, "2026-12-17");
assert.equal(paid.filter((n) => n.group === "fine").length, 0, "pagamento encerra as cobranças daquela multa");

// Manutenção: 45 dias → 24/01/2027; aviso 5 dias antes, ao motorista da locação em curso e à locadora.
const mntAt = (today: string, d = data) => buildNotices(d, DEFAULT_SETTINGS, today).filter((n) => n.group === "maintenance");
assert.equal(mntAt("2027-01-18").length, 0, "6 dias antes: ainda não");
const soon = mntAt("2027-01-19")[0];
assert.equal(soon.key, "maintenance-next:m1");
assert.equal(soon.clientId, "c1", "motorista recebe");
assert.match(soon.clientText!, /troca de óleo do veículo ABC1D23\. Você já fez\?/);
assert.match(soon.adminText, /Manutenção próxima · ABC1D23 · Troca de óleo · prevista para 24\/01\/2027 · motorista Motorista Teste/);
const overdue = mntAt("2027-01-26")[0];
assert.equal(overdue.urgent, true);
assert.match(overdue.key, /^maintenance-next:m1:late:0$/);
// Nova troca registrada: a antiga para de avisar.
const renewed = { ...data, maintenance: [...data.maintenance, { id: "m2", vehicleId: "v1", date: "2027-01-20", description: "Troca de óleo", type: "oil", status: "done", nextIntervalDays: 45 }] } as unknown as Collections;
assert.equal(mntAt("2027-01-26", renewed).length, 0, "registrou a nova troca: sem cobrança da antiga");
// Sem locação em curso: só a locadora.
const parked = { ...data, rentals: [] } as unknown as Collections;
const onlyAdmin = mntAt("2027-01-19", parked)[0];
assert.equal(onlyAdmin.clientId, undefined);
assert.equal(dueForClient([onlyAdmin], new Set()).length, 0, "sem motorista: não envia a cliente");
// Desligado em Configurações: nada.
assert.equal(buildNotices(data, { ...DEFAULT_SETTINGS, notifyMaintenance: false, notifyFines: false }, "2027-01-19").filter((n) => n.group === "maintenance" || n.group === "fine").length, 0);

// ---------- Gasto por veículo (despesas + manutenções realizadas) ----------
const costs = costByVehicle(
  {
    expenses: [
      { id: "e1", date: "2026-12-05", description: "Pneus", vehicleId: "v1", amount: 900, paid: true, category: "parts" },
      { id: "e2", date: "2026-12-06", description: "Seguro", vehicleId: "v2", amount: 300.1, paid: true, category: "insurance" },
      { id: "e3", date: "2026-12-07", description: "Aluguel da garagem", amount: 1000, paid: true, category: "recurring" },
      { id: "e4", date: "2026-11-30", description: "Fora do mês", vehicleId: "v1", amount: 50, paid: true, category: "fuel" },
    ],
    maintenance: [
      { id: "m1", vehicleId: "v1", date: "2026-12-10", description: "Óleo", status: "done", amount: 180 },
      { id: "m2", vehicleId: "v2", date: "2026-12-11", description: "Agendada", status: "scheduled", amount: 999 },
    ],
  } as unknown as Collections,
  "2026-12-01",
  "2026-12-31",
);
assert.deepEqual(costs.map((c) => [c.vehicleId, c.expenses, c.maintenance, c.total]), [
  ["v1", 900, 180, 1080],
  [null, 1000, 0, 1000],
  ["v2", 300.1, 0, 300.1],
], "por veículo, frota geral à parte, só manutenção realizada e só o mês");
assert.equal(costs.reduce((a, c) => a + c.total, 0), 2380.1, "total da frota");

console.log("✓ fleet-ops: multa 7 dias (5º lembrete, 7º quebra contratual, depois a cada 3 dias, paga encerra) e manutenção por dias (motorista + locadora)");

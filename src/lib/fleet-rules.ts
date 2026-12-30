/**
 * Regras de operação da frota (puras, sem I/O; testadas em scripts/check-fleet-ops.ts).
 * Multa: prazo contratual = data da notificação + N dias; lembrete no dia D e aviso de quebra contratual no prazo.
 * Manutenção: próxima data = realização + intervalo em dias; aviso ao motorista e à locadora antes de vencer.
 */
import type { Collections } from "@/repositories/types";
import type { CompanySettings, Fine, Maintenance, MaintenanceType } from "@/types";
import { addDays, daysBetween } from "./utils";

export const MAINTENANCE_TYPE_LABEL: Record<MaintenanceType, string> = {
  oil: "Troca de óleo",
  belt: "Correia dentada",
  tires: "Pneus",
  brakes: "Freios",
  revision: "Revisão",
  other: "Outra manutenção",
};

/** Intervalo sugerido ao escolher o tipo (a locadora pode trocar). */
export const MAINTENANCE_DEFAULT_DAYS: Partial<Record<MaintenanceType, number>> = { oil: 45, revision: 180, brakes: 180, tires: 365, belt: 730 };

export const fineSettings = (s: Pick<CompanySettings, "fineDueDays" | "fineReminderDay">) => {
  const due = Math.min(90, Math.max(1, Math.round(s.fineDueDays ?? 7)));
  const remind = Math.min(due, Math.max(1, Math.round(s.fineReminderDay ?? 5)));
  return { due, remind };
};

/** Prazo contratual de pagamento da multa a partir da data da notificação. */
export const fineContractDeadline = (noticeDate: string, dueDays = 7) => addDays(noticeDate, dueDays);

export type FineStage = "none" | "reminder" | "deadline" | "late";

/**
 * Etapa da multa hoje. `reminder`: do dia do lembrete até a véspera do prazo; `deadline`: no dia do prazo;
 * `late`: depois do prazo (continua lembrando). Paga/contestada ou sem data de notificação = `none`.
 */
export function fineStage(f: Pick<Fine, "status" | "noticeDate" | "contractDeadline">, today: string, s: { due: number; remind: number }): FineStage {
  if (f.status === "paid" || f.status === "contested" || !f.noticeDate) return "none";
  const deadline = f.contractDeadline ?? fineContractDeadline(f.noticeDate, s.due);
  if (today > deadline) return "late";
  if (today === deadline) return "deadline";
  return daysBetween(f.noticeDate, today) >= s.remind ? "reminder" : "none";
}

/** Próxima data prevista de uma manutenção (salva ou calculada pelo intervalo). */
export const nextMaintenanceDate = (m: Pick<Maintenance, "date" | "nextDate" | "nextIntervalDays">) =>
  m.nextDate ?? (m.nextIntervalDays ? addDays(m.date, m.nextIntervalDays) : undefined);

/**
 * Manutenção realizada que já tem outra mais nova do mesmo tipo no mesmo carro não gera aviso
 * (a próxima já foi feita e registrada).
 */
export function supersededMaintenance(m: Maintenance, all: Maintenance[]) {
  const type = m.type ?? "other";
  if (type === "other") return false;
  return all.some((o) => o.id !== m.id && o.vehicleId === m.vehicleId && (o.type ?? "other") === type && o.status === "done" && o.date > m.date);
}

export interface VehicleCost {
  vehicleId: string | null;
  expenses: number;
  maintenance: number;
  total: number;
  count: number;
}

/**
 * Gasto por veículo no período [from, to] (datas ISO, inclusive): despesas lançadas + manutenções realizadas.
 * Despesa sem veículo fica em "Frota (geral)" (vehicleId null). Ordenado do maior para o menor.
 */
export function costByVehicle(data: Pick<Collections, "expenses" | "maintenance">, from = "0000-01-01", to = "9999-12-31"): VehicleCost[] {
  const map = new Map<string | null, VehicleCost>();
  const row = (id: string | null) => map.get(id) ?? (map.set(id, { vehicleId: id, expenses: 0, maintenance: 0, total: 0, count: 0 }), map.get(id)!);
  const inRange = (d: string) => d >= from && d <= to;
  for (const e of data.expenses) {
    if (!inRange(e.date)) continue;
    const r = row(e.vehicleId ?? null);
    r.expenses += e.amount;
    r.count++;
  }
  // Serviço com nota ligada já está contado na despesa.
  const linked = new Set(data.expenses.map((e) => e.maintenanceId).filter(Boolean));
  for (const m of data.maintenance) {
    if (m.status !== "done" || !inRange(m.date) || !m.amount || linked.has(m.id)) continue;
    const r = row(m.vehicleId);
    r.maintenance += m.amount;
    r.count++;
  }
  for (const r of map.values()) r.total = Math.round((r.expenses + r.maintenance) * 100) / 100;
  return [...map.values()].sort((a, b) => b.total - a.total);
}

/** Motorista com locação em curso do veículo (quem recebe o aviso de manutenção). */
export function currentDriverId(data: Pick<Collections, "rentals">, vehicleId: string) {
  return data.rentals.find((r) => r.vehicleId === vehicleId && (r.status === "active" || r.status === "late"))?.clientId;
}

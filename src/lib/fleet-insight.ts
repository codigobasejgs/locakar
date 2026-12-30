/** Itens 16 (próxima revisão pelo uso) e 25 (exceções do rastreador). Puro. */
import { addDays, daysBetween } from "./utils";
import type { Maintenance } from "@/types";

export interface Reading { vehicleId: string; km: number; readAt: string; source: string; quality: "ok" | "review" | "rejected" }

export interface UsageBase {
  /** km por dia nos últimos 90 dias; null = sem base suficiente (o motivo vai em `why`). */
  perDay: number | null;
  why?: string;
  last?: Reading;
  ageDays?: number;
}
/** Exige 2 leituras boas com 7 dias ou mais entre elas e a última com até 45 dias. */
export function usageBase(readings: Reading[], today: string): UsageBase {
  const ok = readings.filter((r) => r.quality === "ok").sort((a, b) => a.readAt.localeCompare(b.readAt)), last = ok.at(-1);
  if (!last) return { perDay: null, why: "Nenhuma leitura de quilometragem conferida." };
  const ageDays = daysBetween(last.readAt.slice(0, 10), today), base = { last, ageDays };
  if (ageDays > 45) return { ...base, perDay: null, why: `Última leitura há ${ageDays} dias: registre a quilometragem atual.` };
  const first = ok.find((r) => daysBetween(r.readAt.slice(0, 10), last.readAt.slice(0, 10)) <= 90)!, days = (Date.parse(last.readAt) - Date.parse(first.readAt)) / 86_400_000;
  if (days < 7) return { ...base, perDay: null, why: "É preciso ter duas leituras com pelo menos 7 dias entre elas." };
  return { ...base, perDay: Math.round(((last.km - first.km) / days) * 10) / 10 };
}

export interface ServiceForecast { due: string | null; by: "km" | "date" | null; kmLeft: number | null; status: "overdue" | "soon" | "ok" | "unknown"; explain: string }
/** O que vencer primeiro: data marcada ou quilometragem projetada pelo uso observado. */
export function forecastService(m: Pick<Maintenance, "nextKm" | "nextDate">, base: UsageBase, today: string): ServiceForecast {
  const km = base.last?.km, left = m.nextKm != null && km != null ? m.nextKm - km : null;
  let byKm: string | null = null;
  if (left != null && left <= 0) byKm = today;
  else if (left != null && base.perDay && base.perDay > 0) byKm = addDays(base.last!.readAt.slice(0, 10), Math.floor(left / base.perDay));
  const due = [m.nextDate, byKm].filter((x): x is string => Boolean(x)).sort()[0] ?? null, by = due == null ? null : due === byKm && due !== m.nextDate ? "km" : "date";
  const days = due ? daysBetween(today, due) : null, status = (left != null && left <= 0) || (days != null && days < 0) ? "overdue" : days == null ? "unknown" : days <= 15 ? "soon" : "ok";
  const explain = due == null ? (base.why ?? "Defina a próxima revisão por data ou quilometragem.") : by === "km" ? (left! <= 0 ? `Passou ${Math.abs(left!)} km do previsto.` : `Faltam ${left} km; o carro roda ${base.perDay} km por dia.`) : `Data marcada${base.perDay == null && m.nextKm ? `. Previsão por km indisponível: ${base.why}` : "."}`;
  return { due, by, kmLeft: left, status, explain };
}

export interface Occupied { startAt: string; endAt: string | null; kind: string }
/** Janelas de oficina com menos impacto: primeiro as livres, começando pela data mais próxima do vencimento. */
export function serviceWindows(busy: Occupied[], from: string, until: string, hours: number, count = 3): { start: string; end: string; free: boolean }[] {
  const out: { start: string; end: string; free: boolean }[] = [];
  for (let d = from; d <= until && out.length < 60; d = addDays(d, 1)) {
    if ([0].includes(new Date(`${d}T12:00:00Z`).getUTCDay())) continue; // domingo
    const start = new Date(`${d}T08:00:00-03:00`), end = new Date(start.getTime() + hours * 3_600_000);
    out.push({ start: start.toISOString(), end: end.toISOString(), free: !busy.some((b) => Date.parse(b.startAt) < end.getTime() && (b.endAt == null || Date.parse(b.endAt) > start.getTime())) });
  }
  return out.sort((a, b) => Number(b.free) - Number(a.free) || b.start.localeCompare(a.start)).slice(0, count);
}

/* ---------- Rastreador ---------- */

export interface Snapshot { vehicleId: string; readAt: string | null; receivedAt: string; km: number | null; moving: boolean | null; status: "ok" | "incomplete" | "unavailable"; error?: string | null }
export type ExceptionKind = "no_signal" | "old_reading" | "incomplete" | "moving_idle" | "km_gap" | "return_unconfirmed";
export interface Exception { vehicleId: string; kind: ExceptionKind; urgent: boolean; text: string; action: string }
/** Leitura antiga nunca confirma nada: só avisa que precisa de conferência. Nenhuma regra aciona o veículo. */
export function telemetryExceptions(snaps: Snapshot[], cars: { id: string; odometer?: number; rented: boolean; dueReturn?: string | null }[], nowMs: number, maxHours = 24): Exception[] {
  const out: Exception[] = [];
  for (const car of cars) {
    const s = snaps.find((x) => x.vehicleId === car.id);
    if (!s) continue;
    const add = (kind: ExceptionKind, urgent: boolean, text: string, action: string) => out.push({ vehicleId: car.id, kind, urgent, text, action });
    if (s.status === "unavailable") { add("no_signal", false, `Rastreador indisponível${s.error ? `: ${s.error}` : ""}.`, "Registre a quilometragem manualmente se precisar."); continue; }
    if (s.status === "incomplete" || !s.readAt) { add("incomplete", false, "O rastreador respondeu sem a data da leitura.", "Confira o cadastro do aparelho."); continue; }
    const hours = Math.floor((nowMs - Date.parse(s.readAt)) / 3_600_000), fresh = hours <= maxHours;
    if (!fresh) add("old_reading", hours > 72, `Última leitura há ${hours >= 48 ? `${Math.floor(hours / 24)} dias` : `${hours} horas`}.`, "Confirme com o motorista e verifique o aparelho.");
    if (fresh && s.moving && !car.rented) add("moving_idle", true, "Veículo em movimento sem locação em andamento.", "Confirme se é transferência, oficina ou uso indevido.");
    if (fresh && s.km != null && car.odometer && Math.abs(s.km - car.odometer) > 500) add("km_gap", false, `Rastreador marca ${s.km} km e o cadastro ${car.odometer} km.`, "Confira o painel do carro antes de corrigir.");
    if (car.dueReturn && Date.parse(car.dueReturn) < nowMs && car.rented) add("return_unconfirmed", true, fresh ? "Devolução vencida e veículo ainda com o cliente." : "Devolução vencida; a posição é antiga e não confirma onde o carro está.", "Fale com o cliente e registre a devolução na locação.");
  }
  return out.sort((a, b) => Number(b.urgent) - Number(a.urgent));
}

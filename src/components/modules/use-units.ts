"use client";

import { rows, useModuleQuery } from "./kit";

export interface Unit { id: string; code: string; name: string; timezone: string; address: string | null; city: string | null; state: string | null; cep: string | null; phone: string | null; hours: Record<string, [string, string]>; prep_minutes: number; is_default: boolean; active: boolean }

export const SAMPLE_UNITS: Unit[] = [
  { id: "u1", code: "MATRIZ", name: "Loja Centro", timezone: "America/Sao_Paulo", address: "Av. Principal, 100", city: "Campinas", state: "SP", cep: null, phone: null, hours: { "1": ["08:00", "18:00"], "2": ["08:00", "18:00"], "3": ["08:00", "18:00"], "4": ["08:00", "18:00"], "5": ["08:00", "18:00"], "6": ["08:00", "12:00"] }, prep_minutes: 45, is_default: true, active: true },
  { id: "u2", code: "AERO", name: "Pátio Aeroporto", timezone: "America/Sao_Paulo", address: "Rod. Santos Dumont, km 66", city: "Campinas", state: "SP", cep: null, phone: null, hours: {}, prep_minutes: 60, is_default: false, active: true },
];

/** Unidades da locadora. Lista vazia = loja única: nenhuma tela exige cadastrar unidade. */
export function useUnits() {
  const q = useModuleQuery<Unit[]>((db) => rows(db.from("units").select("*").order("name")), SAMPLE_UNITS);
  const units = (q.data ?? []).filter((u) => u.active);
  return { ...q, all: q.data ?? [], units, options: units.map((u) => ({ value: u.id, label: u.name })), name: (id?: string | null) => (id ? ((q.data ?? []).find((u) => u.id === id)?.name ?? "—") : "Sem unidade"), tz: (id?: string | null) => ((q.data ?? []).find((u) => u.id === id) ?? (q.data ?? []).find((u) => u.is_default))?.timezone ?? "America/Sao_Paulo" };
}

/** Data e hora locais da unidade → instante com fuso ("2027-01-10T09:00" em Manaus → ...-04:00). */
export function zoned(local: string, tz: string) {
  const guess = new Date(`${local.slice(0, 16)}:00Z`);
  if (Number.isNaN(guess.getTime())) return "";
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(guess).map((p) => [p.type, p.value]));
  const offset = Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:00Z`) - guess.getTime();
  return new Date(guess.getTime() - offset).toISOString();
}

"use client";

import { Plus, Truck } from "lucide-react";
import { ItemList, ModulePage, Section, State, hoursFromNow, rows, rpc, useAction, useModule, useModuleQuery, when } from "@/components/modules/kit";
import { SAMPLE_UNITS, zoned, type Unit } from "@/components/modules/use-units";
import { Button } from "@/components/ui/button";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import type { Tone } from "@/lib/constants";

interface Transfer { id: string; vehicle_id: string; from_unit: string; to_unit: string; status: string; leave_at: string; arrive_at: string; left_at: string | null; arrived_at: string | null; arrived_unit: string | null; km_out: number | null; km_in: number | null; note: string | null }
const STATUS: Record<string, [string, Tone]> = { scheduled: ["Agendada", "info"], in_transit: ["Em trânsito", "warning"], arrived: ["Chegou", "success"], cancelled: ["Cancelada", "neutral"] };
const DAYS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const ZONES = [["America/Sao_Paulo", "Brasília"], ["America/Manaus", "Amazonas"], ["America/Cuiaba", "Mato Grosso"], ["America/Campo_Grande", "Mato Grosso do Sul"], ["America/Rio_Branco", "Acre"], ["America/Porto_Velho", "Rondônia"], ["America/Boa_Vista", "Roraima"], ["America/Belem", "Pará"], ["America/Fortaleza", "Ceará"], ["America/Recife", "Pernambuco"], ["America/Bahia", "Bahia"], ["America/Noronha", "Fernando de Noronha"]];

export default function UnitsPage() {
  const { data, refresh } = useAdminData();
  const { vehicleById, vehicleOptions } = useLookups();
  const { allowed } = useModule("branches");
  const query = useModuleQuery(async (db) => {
    const [units, transfers] = await Promise.all([rows<Unit>(db.from("units").select("*").order("name")), rows<Transfer>(db.from("vehicle_transfers").select("*").order("leave_at", { ascending: false }).limit(100))]);
    return { units, transfers };
  }, { units: SAMPLE_UNITS, transfers: [{ id: "t1", vehicle_id: data!.vehicles[0]?.id ?? "", from_unit: "u1", to_unit: "u2", status: "in_transit", leave_at: hoursFromNow(0), arrive_at: hoursFromNow(1), left_at: hoursFromNow(0), arrived_at: null, arrived_unit: null, km_out: 45000, km_in: null, note: "Exemplo" }] as Transfer[] });
  const action = useAction(() => { query.reload(); void refresh("vehicles"); });
  const { units, transfers } = query.data ?? { units: [], transfers: [] };
  const name = (id: string | null) => units.find((u) => u.id === id)?.name ?? "—", home = units.find((u) => u.is_default), inUnit = (u: Unit) => data!.vehicles.filter((v) => v.status !== "sold" && (v.unitId ?? home?.id) === u.id).length;
  const options = units.filter((u) => u.active).map((u) => ({ value: u.id, label: u.name }));

  const form = (u?: Unit) => action.open({
    title: u ? "Editar unidade" : "Nova unidade", size: "lg", description: "Horário no formato 08:00-18:00. Dia em branco = fechado. Todos em branco = sem restrição.",
    initial: { code: u?.code ?? "", name: u?.name ?? "", timezone: u?.timezone ?? "America/Sao_Paulo", address: u?.address ?? "", city: u?.city ?? "", state: u?.state ?? "", prep: String(u?.prep_minutes ?? 0), ...Object.fromEntries(DAYS.map((_, i) => [`h${i}`, u?.hours[String(i)]?.join("-") ?? ""])) },
    fields: [{ name: "code", label: "Código", required: true, maxLength: 12, placeholder: "MATRIZ" }, { name: "name", label: "Nome", required: true }, { name: "timezone", label: "Fuso horário", type: "select", required: true, options: ZONES.map(([value, label]) => ({ value, label })) }, { name: "prep", label: "Preparo entre locações (min)", type: "number", min: 0, max: 1440, required: true }, { name: "address", label: "Endereço", wide: true }, { name: "city", label: "Cidade" }, { name: "state", label: "UF", maxLength: 2 }, ...DAYS.map((d, i) => ({ name: `h${i}`, label: d, placeholder: "08:00-18:00", maxLength: 11 }))],
    run: (v) => {
      const hours: Record<string, string[]> = {};
      DAYS.forEach((d, i) => { const t = v[`h${i}`].trim(); if (!t) return; const m = t.match(/^(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})$/); if (!m) throw new Error(`${d}: use o formato 08:00-18:00.`); hours[i] = [m[1], m[2]]; });
      return rpc("save_unit", { p_id: u?.id ?? null, p: { code: v.code, name: v.name, timezone: v.timezone, address: v.address, city: v.city, state: v.state, prepMinutes: Number(v.prep), hours } });
    },
  });
  const move = (t: Transfer, a: "leave" | "arrive" | "cancel") => action.open({
    title: { leave: "Registrar saída", arrive: "Registrar chegada", cancel: "Cancelar transferência" }[a], submit: "Confirmar", danger: a === "cancel", initial: { unit: t.to_unit },
    fields: a === "cancel" ? [] : [{ name: "km", label: "Quilometragem no painel", type: "number", min: 0, required: true }, ...(a === "arrive" ? [{ name: "unit", label: "Chegou em", type: "select" as const, options, required: true, hint: "Pode ser diferente do destino previsto" }] : [])],
    run: (v) => rpc("move_transfer", { p_id: t.id, p_action: a, p_km: v.km ? Number(v.km) : null, p_unit: a === "arrive" ? v.unit : null }),
  });

  return (
    <ModulePage module="branches" tour="units" query={query} actions={<>{allowed("settings") && <Button variant="outline" onClick={() => form()}><Plus /> Nova unidade</Button>}{allowed("operate") && options.length > 1 && <Button data-tour="units-new" onClick={() => action.open({
      title: "Agendar transferência", submit: "Agendar", description: "O carro fica ocupado no trajeto e só entra no destino quando a chegada for registrada.", fields: [{ name: "vehicle", label: "Veículo", type: "select", required: true, options: vehicleOptions }, { name: "to", label: "Destino", type: "select", required: true, options }, { name: "leave", label: "Saída", type: "datetime-local", required: true }, { name: "arrive", label: "Chegada prevista", type: "datetime-local", required: true }, { name: "note", label: "Motorista ou observação", wide: true }],
      run: (v) => { const tz = home?.timezone ?? "America/Sao_Paulo"; return rpc("schedule_transfer", { p_vehicle: v.vehicle, p_to: v.to, p_leave: zoned(v.leave, tz), p_arrive: zoned(v.arrive, units.find((u) => u.id === v.to)?.timezone ?? tz), p_note: v.note || null }); },
    })}><Truck /> Transferir veículo</Button>}</>}>
      <Section title="Unidades" description="Quem tem uma loja só não precisa cadastrar nada: a operação continua igual." tour="units-list">
        <ItemList empty={{ title: "Nenhuma unidade cadastrada", description: "A primeira cadastrada vira a padrão e recebe todos os veículos atuais." }} items={units.map((u) => ({ id: u.id, title: `${u.name}${u.is_default ? " (padrão)" : ""}`, detail: <>{[u.address, u.city && `${u.city}/${u.state ?? ""}`].filter(Boolean).join(" · ") || "Sem endereço"}<span className="block">{Object.keys(u.hours).length ? DAYS.map((d, i) => u.hours[i] && `${d} ${u.hours[i].join("-")}`).filter(Boolean).join(" · ") : "Sem restrição de horário"} · preparo de {u.prep_minutes} min · fuso {ZONES.find(([z]) => z === u.timezone)?.[1] ?? u.timezone}</span></>, value: `${inUnit(u)} veículo(s)`, state: u.active ? undefined : <State map={{ x: ["Desativada", "neutral"] }} value="x" />, actions: allowed("settings") && <Button size="sm" variant="ghost" onClick={() => form(u)}>Editar</Button> }))} />
      </Section>
      <Section title="Transferências" tour="units-transfers">
        <ItemList empty={{ title: "Nenhuma transferência" }} items={transfers.map((t) => ({ id: t.id, title: `${vehicleById.get(t.vehicle_id)?.plate ?? "—"} · ${name(t.from_unit)} para ${name(t.arrived_unit ?? t.to_unit)}`, detail: <>Saída {when(t.left_at ?? t.leave_at)} · chegada {when(t.arrived_at ?? t.arrive_at)}{t.km_out != null && ` · saiu com ${t.km_out} km`}{t.km_in != null && `, chegou com ${t.km_in} km`}{t.arrived_unit && t.arrived_unit !== t.to_unit && <span className="block text-amber-300">Destino previsto era {name(t.to_unit)}</span>}{t.note && <span className="block">{t.note}</span>}</>, state: <State map={STATUS} value={t.status} />, actions: allowed("operate") && <>{t.status === "scheduled" && <><Button size="sm" onClick={() => move(t, "leave")}>Saiu</Button><Button size="sm" variant="ghost" onClick={() => move(t, "cancel")}>Cancelar</Button></>}{t.status === "in_transit" && <Button size="sm" onClick={() => move(t, "arrive")}>Chegou</Button>}</> }))} />
      </Section>
      {action.dialog}
    </ModulePage>
  );
}

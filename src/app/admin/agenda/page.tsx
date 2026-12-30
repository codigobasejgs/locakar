"use client";

import { ChevronLeft, ChevronRight, Plus, SlidersHorizontal } from "lucide-react";
import { useMemo, useState } from "react";
import { ModulePage, rpc, useAction, useModule, useModuleQuery, when, rpcRows } from "@/components/modules/kit";
import { useUnits, zoned } from "@/components/modules/use-units";
import { Button } from "@/components/ui/button";
import { Card, EmptyState } from "@/components/ui/card";
import { Select } from "@/components/ui/form";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import { useOrganization } from "@/hooks/use-organization";
import { moduleSetting } from "@/lib/modules";
import { addDays, cn, newId, todaySP } from "@/lib/utils";

interface Slot { vehicle_id: string; kind: string; ref_id: string; start_at: string; end_at: string | null; busy_until: string | null; client_id: string | null; unit_id: string | null; note: string | null }
const KIND: Record<string, { label: string; bar: string }> = {
  rental: { label: "Locação", bar: "bg-emerald-500/80 text-black" }, reservation: { label: "Reserva", bar: "bg-sky-400/80 text-black" }, hold: { label: "Vaga retida", bar: "bg-amber-300/80 text-black" },
  maintenance: { label: "Oficina", bar: "bg-orange-400/85 text-black" }, transfer: { label: "Transferência", bar: "bg-violet-300/85 text-black" },
};
const DAY = 86_400_000;

export default function SchedulePage() {
  const { data, refresh } = useAdminData();
  const { clientName, clientOptions, vehicleById } = useLookups();
  const { modules, reload } = useOrganization();
  const { allowed } = useModule("scheduling");
  const units = useUnits();
  const [from, setFrom] = useState(todaySP());
  const [days, setDays] = useState(7);
  const [unit, setUnit] = useState("");
  const tz = units.tz(unit), start = Date.parse(zoned(`${from}T00:00`, tz)), end = start + days * DAY;
  const prep = Number(moduleSetting(modules, "scheduling", "prepMinutes", 0));

  // Exemplo da demonstração: as locações e reservas fictícias do próprio painel.
  const sample = useMemo<Slot[]>(() => [
    ...data!.rentals.filter((r) => r.status === "active" || r.status === "late").map((r) => ({ vehicle_id: r.vehicleId, kind: "rental", ref_id: r.id, start_at: `${r.startDate}T11:00:00Z`, end_at: r.endDate ? `${r.endDate}T21:00:00Z` : null, busy_until: r.endDate ? `${r.endDate}T21:45:00Z` : null, client_id: r.clientId, unit_id: null, note: null })),
    ...data!.reservations.filter((r) => r.status === "confirmed" || r.status === "pending").map((r) => ({ vehicle_id: r.vehicleId, kind: "reservation", ref_id: r.id, start_at: `${r.startDate}T12:00:00Z`, end_at: `${r.endDate}T20:00:00Z`, busy_until: `${r.endDate}T20:45:00Z`, client_id: r.clientId, unit_id: null, note: null })),
  ], [data]);
  const query = useModuleQuery<Slot[]>(() => rpcRows("schedule_view", { p_from: new Date(start).toISOString(), p_to: new Date(end).toISOString() }), sample, `${from}|${days}|${tz}`);
  const action = useAction(() => { query.reload(); void refresh("reservations"); });
  const slots = (query.data ?? []).filter((s) => Date.parse(s.start_at) < end && (s.busy_until == null || Date.parse(s.busy_until) > start));
  const fleet = data!.vehicles.filter((v) => v.status !== "sold" && (!unit || v.unitId === unit)).sort((a, b) => a.plate.localeCompare(b.plate));
  const cols = Array.from({ length: days }, (_, i) => addDays(from, i));
  const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit", timeZone: "UTC" });
  const text = (s: Slot) => `${KIND[s.kind]?.label ?? s.kind}${s.client_id ? ` · ${clientName(s.client_id)}` : s.note ? ` · ${s.note}` : ""}`;
  const span = (s: Slot) => `${when(s.start_at, tz)} até ${s.end_at ? when(s.end_at, tz) : "data em aberto"}`;

  const book = (vehicleId = "") => action.open({
    title: "Nova reserva com horário", submit: "Reservar", success: "Reserva confirmada.", description: `O sistema confere locações, reservas, oficina e transferências${prep ? ` e soma ${prep} min de preparo` : ""}.`,
    initial: { vehicleId, start: `${from}T09:00`, end: `${addDays(from, 1)}T09:00`, unitId: unit, prep: "" },
    fields: [{ name: "vehicleId", label: "Veículo", type: "select", required: true, options: fleet.map((v) => ({ value: v.id, label: `${v.plate} · ${v.name}` })) }, { name: "clientId", label: "Cliente", type: "select", required: true, options: clientOptions }, { name: "start", label: "Retirada", type: "datetime-local", required: true }, { name: "end", label: "Devolução", type: "datetime-local", required: true }, { name: "unitId", label: "Retirada em", type: "select", options: units.options, placeholder: "Loja única" }, { name: "returnUnitId", label: "Devolução em", type: "select", options: units.options, placeholder: "Mesma loja" }, { name: "prep", label: "Preparo (min)", type: "number", min: 0, max: 1440, hint: "Em branco: o da unidade ou da agenda" }, { name: "notes", label: "Observação", type: "textarea" }],
    run: async (v) => {
      if (v.end <= v.start) throw new Error("A devolução precisa ser depois da retirada.");
      const { getSupabase } = await import("@/lib/supabase/client"), { pinnedOrg, assertSameOrg } = await import("@/lib/org-path"), { isSupabaseEnabled } = await import("@/lib/supabase/env"), { dbErrorMessage } = await import("@/repositories/mapping");
      if (!isSupabaseEnabled) throw new Error("Demonstração: esta ação não grava nada.");
      await assertSameOrg();
      const { error } = await getSupabase().from("reservations").insert({ id: newId(), organization_id: pinnedOrg(), client_id: v.clientId, vehicle_id: v.vehicleId, start_date: v.start.slice(0, 10), start_time: v.start.slice(11, 16), end_date: v.end.slice(0, 10), end_time: v.end.slice(11, 16), unit_id: v.unitId || null, return_unit_id: v.returnUnitId || null, prep_minutes: v.prep ? Number(v.prep) : null, notes: v.notes || null, status: "confirmed" });
      if (error) throw new Error(dbErrorMessage(error));
    },
  });

  return (
    <ModulePage module="scheduling" tour="schedule" query={query} actions={<>
      {allowed("settings") && <Button variant="outline" onClick={() => action.open({ title: "Tempo de preparo", initial: { prep: String(prep) }, fields: [{ name: "prep", label: "Minutos entre a devolução e a próxima retirada", type: "number", min: 0, max: 1440, required: true, hint: "Cada unidade pode ter o próprio tempo", wide: true }], run: async (v) => { await rpc("save_module_settings", { p_module: "scheduling", p_settings: { prepMinutes: Number(v.prep) } }); await reload(); } })}><SlidersHorizontal /> Preparo: {prep} min</Button>}
      {allowed("operate") && <Button data-tour="schedule-new" onClick={() => book()}><Plus /> Reservar</Button>}
    </>}>
      <div className="mb-4 flex flex-wrap items-center gap-2" data-tour="schedule-controls">
        <Button variant="outline" size="icon" aria-label="Período anterior" onClick={() => setFrom(addDays(from, -days))}><ChevronLeft /></Button>
        <Button variant="outline" onClick={() => setFrom(todaySP())}>Hoje</Button>
        <Button variant="outline" size="icon" aria-label="Próximo período" onClick={() => setFrom(addDays(from, days))}><ChevronRight /></Button>
        <Select aria-label="Período mostrado" value={String(days)} onChange={(e) => setDays(Number(e.target.value))} options={[{ value: "1", label: "1 dia" }, { value: "7", label: "7 dias" }, { value: "14", label: "14 dias" }]} className="w-32" />
        {units.options.length > 0 && <Select aria-label="Unidade" value={unit} onChange={(e) => setUnit(e.target.value)} options={units.options} placeholder="Todas as unidades" className="w-52" />}
        <ul className="ml-auto flex flex-wrap gap-3 text-xs text-muted" aria-label="Legenda">{Object.values(KIND).map((k) => <li key={k.label} className="flex items-center gap-1.5"><span className={cn("size-3 rounded", k.bar)} aria-hidden />{k.label}</li>)}</ul>
      </div>

      {fleet.length === 0 ? <Card><EmptyState title="Nenhum veículo nesta unidade" /></Card> : (
        <>
          {/* Computador: uma linha por veículo */}
          <Card className="hidden overflow-x-auto lg:block" data-tour="schedule-board">
            <div className="min-w-[56rem]">
              <div className="grid border-b border-line text-xs font-semibold text-muted" style={{ gridTemplateColumns: `11rem repeat(${days}, minmax(0, 1fr))` }}>
                <span className="p-3">Veículo</span>{cols.map((d) => <span key={d} className={cn("border-l border-line p-3 capitalize", d === todaySP() && "text-white")}>{dayLabel(d)}</span>)}
              </div>
              {fleet.map((v) => (
                <div key={v.id} className="grid border-b border-line/60 last:border-0" style={{ gridTemplateColumns: "11rem 1fr" }}>
                  <button type="button" onClick={() => allowed("operate") && book(v.id)} className="p-3 text-left hover:bg-white/[0.03]"><span className="block font-mono text-sm font-semibold">{v.plate}</span><span className="block truncate text-xs text-muted">{v.name}</span></button>
                  <div className="relative min-h-14 border-l border-line" style={{ backgroundImage: "linear-gradient(to right, rgb(255 255 255 / 0.07) 1px, transparent 1px)", backgroundSize: `${100 / days}% 100%` }}>
                    {slots.filter((s) => s.vehicle_id === v.id).map((s) => {
                      const a = Math.max(Date.parse(s.start_at), start), b = Math.min(s.end_at ? Date.parse(s.end_at) : end, end), c = Math.min(s.busy_until ? Date.parse(s.busy_until) : end, end), pct = (x: number) => ((x - start) / (end - start)) * 100;
                      return (
                        <div key={`${s.kind}${s.ref_id}`} tabIndex={0} aria-label={`${v.plate}: ${text(s)}, ${span(s)}`} title={`${text(s)}\n${span(s)}`} className="absolute inset-y-2 flex overflow-hidden rounded-md focus-visible:outline-2 focus-visible:outline-white" style={{ left: `${pct(a)}%`, width: `max(${pct(c) - pct(a)}%, 6px)` }}>
                          <span className={cn("block h-full flex-1 truncate px-2 py-1 text-xs font-semibold leading-6", KIND[s.kind]?.bar)} style={{ flexBasis: 0, flexGrow: Math.max(b - a, 1) }}>{text(s)}</span>
                          {c > b && <span aria-hidden className="h-full bg-white/25" style={{ flexGrow: c - b, flexBasis: 0, backgroundImage: "repeating-linear-gradient(45deg, transparent 0 4px, rgb(0 0 0 / 0.35) 4px 6px)" }} />}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </Card>

          {/* Celular: lista por dia, sem arrastar */}
          <ol className="space-y-5 lg:hidden">
            {cols.map((d) => {
              const a = Date.parse(zoned(`${d}T00:00`, tz)), b = a + DAY, mine = slots.filter((s) => (Date.parse(s.start_at) >= a && Date.parse(s.start_at) < b) || (s.end_at && Date.parse(s.end_at) > a && Date.parse(s.end_at) <= b));
              return (
                <li key={d}>
                  <h2 className="mb-2 font-semibold capitalize">{dayLabel(d)}</h2>
                  {mine.length === 0 ? <p className="rounded-xl border border-line px-4 py-3 text-sm text-muted">Nenhuma retirada ou devolução.</p> : (
                    <ul className="divide-y divide-line rounded-2xl border border-line bg-panel">
                      {mine.sort((x, y) => x.start_at.localeCompare(y.start_at)).map((s) => {
                        const out = Date.parse(s.start_at) >= a && Date.parse(s.start_at) < b;
                        return <li key={`${s.kind}${s.ref_id}${out}`} className="flex gap-3 p-4 text-sm"><span className="w-12 shrink-0 font-semibold tabular-nums">{new Date(out ? s.start_at : s.end_at!).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: tz })}</span><span className="min-w-0"><span className="block font-medium">{out ? "Início" : "Fim"} · {text(s)}</span><span className="block text-muted">{vehicleById.get(s.vehicle_id)?.plate} · {span(s)}</span></span></li>;
                      })}
                    </ul>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      )}
      {action.dialog}
    </ModulePage>
  );
}

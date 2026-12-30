"use client";

import { Gauge } from "lucide-react";
import { ItemList, ModulePage, Section, State, hoursFromNow, rows, rpc, rpcRows, useAction, useModule, useModuleQuery, when } from "@/components/modules/kit";
import { zoned } from "@/components/modules/use-units";
import { Button } from "@/components/ui/button";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import { allRows } from "@/lib/all-rows";
import { forecastService, serviceWindows, usageBase, type Reading } from "@/lib/fleet-insight";
import type { Tone } from "@/lib/constants";
import { addDays, formatDate, todaySP } from "@/lib/utils";
import type { Maintenance } from "@/types";

interface Row { id: string; vehicle_id: string; km: number; read_at: string; source: string; quality: Reading["quality"]; reason: string | null }
interface Slot { vehicle_id: string; kind: string; start_at: string; end_at: string | null }
const SOURCE: Record<string, string> = { inspection: "vistoria", rental: "locação", maintenance: "oficina", telemetry: "rastreador", tenant: "aplicativo do locatário", manual: "digitada", swap: "troca" };
const DUE: Record<string, [string, Tone]> = { overdue: ["Vencida", "danger"], soon: ["Próxima", "warning"], ok: ["Em dia", "success"], unknown: ["Sem previsão", "neutral"] };
const BLOCK: Record<string, [string, Tone]> = { proposed: ["Parada proposta", "info"], approved: ["Parada aprovada", "warning"], cancelled: ["Parada cancelada", "neutral"] };

export default function WorkshopPage() {
  const { data, reload } = useAdminData();
  const { vehicleLabel, vehicleOptions, clientName } = useLookups();
  const agenda = useModule("scheduling");
  const today = todaySP(), v0 = data!.vehicles[0]?.id ?? "";
  const query = useModuleQuery(async (db) => ({ readings: await rows<Row>(allRows(db.from("odometer_readings").select("*").or(`quality.eq.review,read_at.gte.${addDays(todaySP(), -400)}`).order("read_at", { ascending: false }).order("id"))), slots: agenda.on ? await rpcRows<Slot>("schedule_view", { p_from: new Date().toISOString(), p_to: new Date(Date.now() + 45 * 864e5).toISOString() }) : [] }), { readings: [{ id: "1", vehicle_id: v0, km: 45000, read_at: hoursFromNow(-20 * 24), source: "inspection", quality: "ok", reason: null }, { id: "2", vehicle_id: v0, km: 47200, read_at: hoursFromNow(-24), source: "telemetry", quality: "ok", reason: null }, { id: "3", vehicle_id: v0, km: 4730, read_at: hoursFromNow(-2), source: "manual", quality: "review", reason: "Menor que a leitura anterior (47200 km)." }] as Row[], slots: [] as Slot[] }, String(agenda.on));
  const action = useAction(query.reload);
  const { readings, slots } = query.data ?? { readings: [], slots: [] }, review = readings.filter((r) => r.quality === "review");
  const base = new Map(data!.vehicles.map((v) => [v.id, usageBase(readings.filter((r) => r.vehicle_id === v.id).map((r) => ({ vehicleId: r.vehicle_id, km: r.km, readAt: r.read_at, source: r.source, quality: r.quality })), today)]));
  const doneNext = data!.maintenance.filter((m) => m.status === "done" && (m.nextKm || m.nextDate) && !data!.maintenance.some((n) => n.vehicleId === m.vehicleId && (n.type ?? "other") === (m.type ?? "other") && n.id !== m.id && n.date > m.date && n.status === "done"));
  const services = [...doneNext, ...data!.maintenance.filter((m) => m.status !== "done")].filter((m) => data!.vehicles.some((v) => v.id === m.vehicleId && v.status !== "sold")).map((m) => ({ m, f: m.status === "done" ? forecastService(m, base.get(m.vehicleId)!, today) : forecastService({ nextDate: m.date }, base.get(m.vehicleId)!, today) })).sort((x, y) => (x.f.due ?? "9999").localeCompare(y.f.due ?? "9999"));
  const block = (m: Maintenance, a: "propose" | "approve" | "cancel", from = "", to = "") => action.open({
    title: { propose: "Programar parada", approve: "Aprovar parada", cancel: "Cancelar parada" }[a], submit: { propose: "Programar", approve: "Aprovar e bloquear agenda", cancel: "Cancelar parada" }[a], danger: a === "cancel", initial: { from, to },
    description: a === "propose" ? "A parada só ocupa a agenda depois de aprovada." : a === "approve" ? "O carro fica bloqueado no período. Reservas atingidas não são canceladas: resolva cada uma." : undefined,
    fields: a === "propose" ? [{ name: "from", label: "Entrada na oficina", type: "datetime-local", required: true }, { name: "to", label: "Saída prevista", type: "datetime-local", required: true }] : [],
    run: async (v) => {
      const hit = await rpc<{ kind: string; clientId: string | null; startAt: string }[]>("plan_maintenance_block", { p_maintenance: m.id, p_action: a, p_from: v.from ? zoned(v.from, "America/Sao_Paulo") : null, p_to: v.to ? zoned(v.to, "America/Sao_Paulo") : null });
      await reload("maintenance", m.id);
      if (hit?.length) (await import("sonner")).toast.warning(`Atinge ${hit.length} compromisso(s): ${hit.map((h) => `${h.kind === "rental" ? "locação" : "reserva"} de ${clientName(h.clientId ?? undefined)} em ${when(h.startAt)}`).join("; ")}.`, { duration: 12_000 });
    },
  });
  const local = (iso: string) => new Date(iso).toLocaleString("sv-SE", { timeZone: "America/Sao_Paulo" }).slice(0, 16).replace(" ", "T");

  return (
    <ModulePage module="predictive_maintenance" tour="workshop" query={query} actions={<Button data-tour="workshop-new" onClick={() => action.open({ title: "Registrar quilometragem", submit: "Registrar", fields: [{ name: "vehicle", label: "Veículo", type: "select", required: true, options: vehicleOptions }, { name: "km", label: "Quilometragem no painel", type: "number", min: 0, required: true }, { name: "at", label: "Lida em", type: "datetime-local", hint: "Em branco: agora" }], run: async (v) => { const q = await rpc<string>("record_odometer", { p_vehicle: v.vehicle, p_km: Number(v.km), p_at: v.at ? zoned(v.at, "America/Sao_Paulo") : new Date().toISOString() }); if (q === "review") (await import("sonner")).toast.warning("Leitura fora do esperado: foi para conferência e não mudou o cadastro."); else await reload("vehicles", v.vehicle); } })}><Gauge /> Registrar km</Button>}>
      {review.length > 0 && <Section title="Leituras para conferir" description="Não mudam o cadastro nem a previsão até alguém decidir." tour="workshop-review">
        <ItemList empty={{ title: "" }} items={review.map((r) => ({ id: r.id, title: vehicleLabel(r.vehicle_id), detail: `${r.reason ?? ""} Origem: ${SOURCE[r.source] ?? r.source}, ${when(r.read_at)}`, value: `${r.km.toLocaleString("pt-BR")} km`, actions: [true, false].map((ok) => <Button key={String(ok)} size="sm" variant={ok ? "outline" : "ghost"} onClick={() => action.open({ title: ok ? "Aceitar leitura" : "Descartar leitura", submit: ok ? "Aceitar" : "Descartar", danger: !ok, description: ok ? "Se for a mais recente, passa a ser a quilometragem do cadastro (ex.: troca de painel)." : undefined, fields: [{ name: "note", label: "O que foi conferido", type: "textarea", required: true }], run: async (v) => { await rpc("review_odometer", { p_id: r.id, p_accept: ok, p_note: v.note }); await reload("vehicles", r.vehicle_id); } })}>{ok ? "Aceitar" : "Descartar"}</Button>) }))} />
      </Section>}
      <Section title="Próximas revisões" description="Vale o que vencer primeiro: a data marcada ou a quilometragem, pelo uso dos últimos 90 dias." tour="workshop-next">
        <ItemList empty={{ title: "Nenhuma revisão programada", description: "Ao concluir um serviço em Manutenções, informe a próxima data ou quilometragem." }} items={services.map(({ m, f }) => {
          const b = base.get(m.vehicleId)!, busy = slots.filter((s) => s.vehicle_id === m.vehicleId).map((s) => ({ startAt: s.start_at, endAt: s.end_at, kind: s.kind })), open = m.status !== "done", limit = f.due && f.due > today ? f.due : addDays(today, 14);
          return {
            id: m.id, title: `${vehicleLabel(m.vehicleId)} · ${m.description}`, detail: <>{f.due ? `${f.status === "overdue" ? "Venceu" : "Prevista"} para ${formatDate(f.due)}. ` : ""}{f.explain}<span className="block">{b.last ? `Última leitura: ${b.last.km.toLocaleString("pt-BR")} km, ${SOURCE[b.last.source] ?? b.last.source}, há ${b.ageDays} dia(s)` : "Sem leitura conferida"}</span>{m.blockFrom && <span className="block">Parada: {when(m.blockFrom)} a {when(m.blockTo)}</span>}</>,
            state: <><State map={DUE} value={f.status} />{m.blockStatus && <State map={BLOCK} value={m.blockStatus} />}</>,
            actions: open && <>{m.blockStatus !== "approved" && <Button size="sm" variant="outline" onClick={() => block(m, "propose", m.blockFrom ? local(m.blockFrom) : `${m.date}T08:00`, m.blockTo ? local(m.blockTo) : `${m.date}T18:00`)}>Programar parada</Button>}{m.blockStatus === "proposed" && <Button size="sm" onClick={() => block(m, "approve")}>Aprovar</Button>}{["proposed", "approved"].includes(m.blockStatus ?? "") && <Button size="sm" variant="ghost" onClick={() => block(m, "cancel")}>Cancelar parada</Button>}</>,
            extra: open && agenda.on && m.blockStatus !== "approved" && <div className="mt-3 flex flex-wrap items-center gap-2 text-sm"><span className="text-muted">Janelas com menos impacto:</span>{serviceWindows(busy, addDays(today, 1), limit < addDays(today, 1) ? addDays(today, 7) : limit, 10).map((w) => <Button key={w.start} size="sm" variant="ghost" onClick={() => block(m, "propose", local(w.start), local(w.end))}>{when(w.start, "America/Sao_Paulo", false)}{w.free ? " · livre" : " · com reserva"}</Button>)}</div>,
          };
        })} />
      </Section>
      {action.dialog}
    </ModulePage>
  );
}

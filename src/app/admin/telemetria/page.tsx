"use client";

import { Gauge, RefreshCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ItemList, ModulePage, Section, State, hoursFromNow, rows, rpc, useAction, useModule, useModuleQuery, when } from "@/components/modules/kit";
import { Button } from "@/components/ui/button";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import { telemetryExceptions, type Snapshot } from "@/lib/fleet-insight";
import { isSupabaseEnabled } from "@/lib/supabase/env";

interface Row { vehicle_id: string; read_at: string | null; received_at: string; km: number | null; moving: boolean | null; status: Snapshot["status"]; error: string | null }
const age = (iso: string | null, now: number) => { if (!iso) return "sem data"; const h = Math.floor((now - Date.parse(iso)) / 3_600_000); return h < 1 ? "há menos de 1 hora" : h < 48 ? `há ${h} hora(s)` : `há ${Math.floor(h / 24)} dias`; };

export default function TelemetryPage() {
  const { data, refresh: reread } = useAdminData();
  const { vehicleById, vehicleLabel } = useLookups();
  const maintenance = useModule("predictive_maintenance");
  const [busy, setBusy] = useState(false);
  const [a, b] = data!.vehicles;
  const query = useModuleQuery(async (db) => ({ list: await rows<Row>(db.from("telemetry_snapshots").select("*")), now: Date.now() }), { list: [{ vehicle_id: a?.id ?? "", read_at: hoursFromNow(-1), received_at: hoursFromNow(0), km: 45120, moving: true, status: "ok" }, { vehicle_id: b?.id ?? "", read_at: hoursFromNow(-80), received_at: hoursFromNow(0), km: 30100, moving: false, status: "ok" }] as Row[], now: Date.parse(hoursFromNow(0)) });
  const action = useAction(() => { query.reload(); void reread("vehicles"); });
  const { list, now } = query.data ?? { list: [], now: 0 };
  const cars = data!.vehicles.filter((v) => v.status !== "sold").map((v) => { const r = data!.rentals.find((x) => x.vehicleId === v.id && (x.status === "active" || x.status === "late")); return { id: v.id, odometer: v.odometer, rented: Boolean(r), dueReturn: r?.endDate ? `${r.endDate}T${r.endTime ?? "23:59"}:00-03:00` : null }; });
  const problems = telemetryExceptions(list.map((s) => ({ vehicleId: s.vehicle_id, readAt: s.read_at, receivedAt: s.received_at, km: s.km, moving: s.moving, status: s.status, error: s.error })), cars, now);
  const refresh = async () => {
    if (!isSupabaseEnabled) return void toast.info("Demonstração: as leituras são de exemplo.");
    setBusy(true);
    try {
      const res = await fetch("/api/selsyn/fleet", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requestId: crypto.randomUUID() }) }), json = await res.json().catch(() => ({}));
      if (!res.ok || json.providerError) throw new Error(json.error ?? json.providerError?.message ?? "O rastreador não respondeu.");
      toast.success("Leituras atualizadas.");
    } catch (e) { toast.error(`${(e as Error).message} Você pode registrar a quilometragem manualmente.`); }
    setBusy(false);
    query.reload();
  };
  const manual = (vehicle = "") => action.open({ title: "Registrar quilometragem", submit: "Registrar", initial: { vehicle }, description: "Use quando o rastreador estiver sem sinal. Valor fora do esperado vai para conferência.", fields: [{ name: "vehicle", label: "Veículo", type: "select", required: true, options: cars.map((c) => ({ value: c.id, label: vehicleLabel(c.id) })) }, { name: "km", label: "Quilometragem no painel", type: "number", min: 0, required: true }], run: (v) => rpc("record_odometer", { p_vehicle: v.vehicle, p_km: Number(v.km), p_at: new Date().toISOString(), p_source: "manual" }) });

  return (
    <ModulePage module="telemetry_exceptions" tour="telemetry" query={query} actions={<>{maintenance.on && <Button variant="outline" onClick={() => manual()}><Gauge /> Registrar km</Button>}<Button disabled={busy} onClick={refresh}><RefreshCw className={busy ? "animate-spin motion-reduce:animate-none" : undefined} /> {busy ? "Consultando…" : "Atualizar leituras"}</Button></>}>
      <Section title="Precisa de atenção" tour="telemetry-exceptions">
        <ItemList empty={{ title: list.length ? "Nenhuma exceção" : "Nenhuma leitura ainda", description: list.length ? "As leituras recentes batem com as locações." : "Vincule os rastreadores em Rastreamento e atualize as leituras." }} items={problems.map((p) => ({ id: `${p.vehicleId}${p.kind}`, title: vehicleLabel(p.vehicleId), detail: <>{p.text}<span className="block">{p.action}</span></>, state: <State map={{ u: ["Urgente", "danger"], n: ["Conferir", "warning"] }} value={p.urgent ? "u" : "n"} />, actions: maintenance.on && ["old_reading", "no_signal", "km_gap"].includes(p.kind) && <Button size="sm" variant="outline" onClick={() => manual(p.vehicleId)}>Registrar km</Button> }))} />
      </Section>
      <Section title="Última leitura" description="Sem mapa nem trajeto: a posição fica só em Rastreamento, para quem tem permissão.">
        <ItemList empty={{ title: "Nenhuma leitura" }} items={list.filter((s) => vehicleById.has(s.vehicle_id)).map((s) => ({ id: s.vehicle_id, title: vehicleLabel(s.vehicle_id), detail: `Leitura de ${when(s.read_at)} (${age(s.read_at, now)}) · consultada em ${when(s.received_at)}`, value: s.km != null ? `${s.km.toLocaleString("pt-BR")} km` : "km não informado", state: <State map={{ ok: ["Recebida", "success"], incomplete: ["Incompleta", "warning"], unavailable: ["Indisponível", "danger"] }} value={s.status} /> }))} />
      </Section>
      {action.dialog}
    </ModulePage>
  );
}

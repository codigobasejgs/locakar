import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { TrackedVehicle } from "@/lib/selsyn";

/** Quilometragem só quando o rastreador informa um sensor de hodômetro. Contador de distância não é hodômetro. */
export function odometerOf(t: Pick<TrackedVehicle, "sensors">) {
  const s = t.sensors.find((x) => /hod[oô]metro|odometer/i.test(x.description ?? ""));
  const n = Number(String(s?.value ?? "").replace(/[^\d.,]/g, "").replace(/\.(?=\d{3}\b)/g, "").replace(",", "."));
  return s && Number.isFinite(n) && n > 0 && n < 5_000_000 ? Math.round(n) : null;
}

/** Grava a última leitura de cada veículo vinculado. Com o módulo desligado a função do banco não grava nada. Só leitura do provedor. */
export async function saveSnapshots(db: SupabaseClient, org: string, vehicles: { id: string; selsyn_rastreavel_id?: string | null }[], fleet: TrackedVehicle[], providerError?: string) {
  const { data: on } = await db.from("org_modules").select("enabled").eq("organization_id", org).eq("module", "telemetry_exceptions").maybeSingle();
  if (!on?.enabled) return;
  await Promise.all(
    vehicles.filter((v) => v.selsyn_rastreavel_id).map((v) => {
      const t = fleet.find((x) => x.id === String(v.selsyn_rastreavel_id)), at = t?.communicatedAt ?? t?.position?.time, time = at ? Date.parse(at) : NaN;
      return db.rpc("save_telemetry", { p_org: org, p_vehicle: v.id, p: t ? { readAt: Number.isFinite(time) ? new Date(time).toISOString() : null, km: odometerOf(t), moving: t.position?.speed != null ? t.position.speed > 5 : null } : { error: providerError ?? "Veículo sem resposta do rastreador" } });
    }),
  );
}

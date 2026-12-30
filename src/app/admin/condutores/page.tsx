"use client";

import { ArrowLeftRight, CheckCircle2, CircleAlert, IdCard, Plus, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { FormDialog } from "@/components/admin/crud-dialogs";
import { PageHeader } from "@/components/admin/page-header";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, EmptyState, StatCard } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/form";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import { DESIGNATION_STATUS, statusOptions } from "@/lib/constants";
import { assertSameOrg, pinnedOrg } from "@/lib/org-path";
import { getSupabase } from "@/lib/supabase/client";
import { isSupabaseEnabled } from "@/lib/supabase/env";
import { formatDate, newId, todayISO } from "@/lib/utils";
import { dbErrorMessage, fromRow, toRow } from "@/repositories/mapping";
import type { DesignationStatus, DriverDesignation } from "@/types";

type Draft = { vehicleId: string; clientId: string; status: DesignationStatus; designatedAt: string; protocol: string; pendingNotes: string };
const OPEN: DesignationStatus[] = ["pending", "requested", "approved", "rejected"];

/**
 * Principal condutor: indicação do motorista de cada veículo no Detran/Senatran.
 * Uma indicação em aberto por veículo; a troca encerra a atual (histórico) e abre uma nova pendente.
 */
export default function DriversPage() {
  const { data } = useAdminData();
  const { clientName, clientOptions, vehicleById } = useLookups();
  const [rows, setRows] = useState<DriverDesignation[] | null>(null);
  const [form, setForm] = useState<{ draft: Draft; editing?: DriverDesignation; swapping?: DriverDesignation } | null>(null);

  const fetchRows = useCallback(async (): Promise<DriverDesignation[]> => {
    if (!isSupabaseEnabled) return [];
    const { data: list, error } = await getSupabase().from("driver_designations").select("*").eq("organization_id", pinnedOrg()).order("created_at", { ascending: false });
    if (error) {
      toast.error(error.code === "PGRST205" ? "Rode a migração do principal condutor no banco." : dbErrorMessage(error));
      return [];
    }
    return (list ?? []).map((r) => fromRow<DriverDesignation>(r));
  }, []);
  const load = useCallback(async () => setRows(await fetchRows()), [fetchRows]);
  useEffect(() => {
    let alive = true;
    fetchRows().then((r) => alive && setRows(r));
    return () => {
      alive = false;
    };
  }, [fetchRows]);

  const vehicles = data!.vehicles.filter((v) => v.status !== "sold");
  const openByVehicle = useMemo(() => new Map((rows ?? []).filter((r) => OPEN.includes(r.status)).map((r) => [r.vehicleId, r])), [rows]);
  // Motorista da locação em curso: quando difere do indicado, há troca a regularizar.
  const driverNow = (vehicleId: string) => data!.rentals.find((r) => r.vehicleId === vehicleId && (r.status === "active" || r.status === "late"))?.clientId;

  const lines = vehicles.map((v) => {
    const d = openByVehicle.get(v.id);
    const now = driverNow(v.id);
    const issues = [
      !d && "Sem indicação cadastrada",
      d && d.status !== "approved" && `Indicação ${DESIGNATION_STATUS[d.status].label.toLowerCase()}`,
      d && now && d.clientId && d.clientId !== now && `Motorista atual (${clientName(now)}) diferente do indicado`,
      d?.pendingNotes,
    ].filter(Boolean) as string[];
    return { v, d, now, issues };
  });
  const regular = lines.filter((l) => !l.issues.length).length;

  const openNew = (vehicleId = "", swapping?: DriverDesignation) =>
    setForm({ draft: { vehicleId, clientId: driverNow(vehicleId) ?? "", status: "pending", designatedAt: todayISO(), protocol: "", pendingNotes: "" }, swapping });
  const openEdit = (d: DriverDesignation) =>
    setForm({ editing: d, draft: { vehicleId: d.vehicleId, clientId: d.clientId ?? "", status: d.status, designatedAt: d.designatedAt ?? "", protocol: d.protocol ?? "", pendingNotes: d.pendingNotes ?? "" } });

  const save = async () => {
    if (!form) return;
    const { draft, editing, swapping } = form;
    if (!draft.vehicleId) return void toast.error("Selecione o veículo.");
    try {
      await assertSameOrg();
      const db = getSupabase().from("driver_designations");
      const body = { clientId: draft.clientId || undefined, status: draft.status, designatedAt: draft.designatedAt || undefined, protocol: draft.protocol.trim() || undefined, pendingNotes: draft.pendingNotes.trim() || undefined };
      if (editing) {
        const { error } = await db.update(toRow(body)).eq("id", editing.id).eq("organization_id", pinnedOrg());
        if (error) throw error;
      } else {
        // Troca de motorista: encerrar a atual e abrir a nova vão num pedido só, ou nada muda (índice único: uma em aberto por veículo).
        const current = swapping ?? openByVehicle.get(draft.vehicleId), org = pinnedOrg();
        const line = (id: string, d: Partial<DriverDesignation>) => ({ ...toRow({ id, vehicleId: draft.vehicleId, clientId: d.clientId, status: d.status, designatedAt: d.designatedAt, protocol: d.protocol, pendingNotes: d.pendingNotes, endedAt: d.endedAt }), organization_id: org });
        const { error } = await db.upsert([...(current ? [line(current.id, { ...current, status: "ended", endedAt: todayISO() })] : []), line(newId(), body)], { onConflict: "id" });
        if (error) throw error;
      }
      toast.success(editing ? "Indicação atualizada." : form.swapping ? "Troca registrada. A indicação anterior foi encerrada." : "Indicação cadastrada.");
      setForm(null);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : dbErrorMessage(e as { code?: string; message: string }));
    }
  };

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setForm((f) => (f ? { ...f, draft: { ...f.draft, [k]: v } } : f));
  const history = (vehicleId: string) => (rows ?? []).filter((r) => r.vehicleId === vehicleId && r.status === "ended");

  return (
    <>
      <PageHeader
        tour="drivers"
        title="Principal condutor"
        description="Indicação do motorista responsável por veículo (Detran/Senatran), situação e pendências."
        actions={
          <Button onClick={() => openNew()}>
            <Plus /> Nova indicação
          </Button>
        }
      />

      <div data-tour="drivers-kpis" className="mb-6 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard label="Veículos" value={vehicles.length} icon={IdCard} />
        <StatCard label="Regulares" value={regular} icon={CheckCircle2} />
        <StatCard label="Com pendência" value={vehicles.length - regular} icon={TriangleAlert} accent />
        <StatCard label="Sem indicação" value={lines.filter((l) => !l.d).length} icon={CircleAlert} />
      </div>

      {rows === null ? (
        <p className="text-sm text-muted">Carregando…</p>
      ) : lines.length === 0 ? (
        <Card>
          <EmptyState title="Nenhum veículo cadastrado" description="Cadastre veículos para controlar o principal condutor." />
        </Card>
      ) : (
        <div data-tour="drivers-list" className="grid gap-3">
          {lines.map(({ v, d, issues }) => (
            <Card key={v.id} className="p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-mono text-sm font-semibold">{v.plate}</p>
                  <p className="text-xs text-muted">{v.name}</p>
                </div>
                <div className="min-w-0 flex-1 text-sm max-sm:order-last max-sm:basis-full">
                  <p>
                    <span className="text-muted">Motorista indicado: </span>
                    {d?.clientId ? clientName(d.clientId) : "—"}
                  </p>
                  <p className="text-xs text-muted">
                    {d?.designatedAt ? `Indicação em ${formatDate(d.designatedAt)}` : "Sem data de indicação"}
                    {d?.protocol ? ` · protocolo ${d.protocol}` : ""}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {d ? <StatusBadge map={DESIGNATION_STATUS} value={d.status} /> : <StatusBadge map={DESIGNATION_STATUS} value="pending" />}
                  {d && (
                    <Button size="sm" variant="outline" onClick={() => openEdit(d)}>
                      Atualizar
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => openNew(v.id, d)}>
                    {d ? <ArrowLeftRight /> : <Plus />} {d ? "Trocar motorista" : "Indicar"}
                  </Button>
                </div>
              </div>
              {issues.length > 0 && (
                <ul className="mt-2 space-y-0.5 text-xs text-amber-300">
                  {issues.map((i) => (
                    <li key={i}>• {i}</li>
                  ))}
                </ul>
              )}
              {history(v.id).length > 0 && (
                <details className="mt-2 text-xs">
                  <summary className="cursor-pointer text-muted">Motoristas anteriores ({history(v.id).length})</summary>
                  <ul className="mt-1 space-y-0.5 text-muted">
                    {history(v.id).map((h) => (
                      <li key={h.id}>
                        {clientName(h.clientId)} · {h.designatedAt ? formatDate(h.designatedAt) : "—"} até {h.endedAt ? formatDate(h.endedAt) : "—"}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </Card>
          ))}
        </div>
      )}

      <FormDialog
        open={!!form}
        onOpenChange={(o) => !o && setForm(null)}
        title={form?.editing ? "Atualizar indicação" : form?.swapping ? "Trocar principal condutor" : "Nova indicação"}
        onSubmit={save}
      >
        {form && (
          <>
            <Field label="Veículo" htmlFor="d-vehicle" required>
              <Select
                id="d-vehicle"
                value={form.draft.vehicleId}
                onChange={(e) => set("vehicleId", e.target.value)}
                disabled={!!form.editing || !!form.swapping}
                options={vehicles.map((v) => ({ value: v.id, label: `${v.plate} · ${v.name}` }))}
                placeholder="Selecione"
                required
              />
            </Field>
            <Field label="Motorista responsável" htmlFor="d-client">
              <Select id="d-client" value={form.draft.clientId} onChange={(e) => set("clientId", e.target.value)} options={clientOptions} placeholder="Selecione" />
            </Field>
            <Field label="Situação da indicação" htmlFor="d-status">
              <Select id="d-status" value={form.draft.status} onChange={(e) => set("status", e.target.value as DesignationStatus)} options={statusOptions(DESIGNATION_STATUS).filter((o) => o.value !== "ended")} />
            </Field>
            <Field label="Data da indicação" htmlFor="d-date">
              <Input id="d-date" type="date" value={form.draft.designatedAt} onChange={(e) => set("designatedAt", e.target.value)} />
            </Field>
            <Field label="Protocolo (opcional)" htmlFor="d-protocol">
              <Input id="d-protocol" value={form.draft.protocol} onChange={(e) => set("protocol", e.target.value)} maxLength={80} />
            </Field>
            <Field label="Pendências de regularização" htmlFor="d-notes" className="sm:col-span-2" hint="Ex.: enviar CNH, termo assinado, aguardando Detran">
              <Textarea id="d-notes" value={form.draft.pendingNotes} onChange={(e) => set("pendingNotes", e.target.value)} maxLength={1000} />
            </Field>
            {form.swapping && (
              <p className="text-xs text-muted sm:col-span-2">
                A indicação atual ({clientName(form.swapping.clientId)}) será encerrada hoje e guardada no histórico do veículo.
              </p>
            )}
            {form.draft.vehicleId && !form.editing && vehicleById.get(form.draft.vehicleId) && !form.swapping && openByVehicle.get(form.draft.vehicleId) && (
              <p className="text-xs text-amber-300 sm:col-span-2">Este veículo já tem indicação em aberto: ela será encerrada e substituída.</p>
            )}
          </>
        )}
      </FormDialog>
    </>
  );
}

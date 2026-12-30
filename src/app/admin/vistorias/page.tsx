"use client";

import { Camera, ClipboardList, RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ItemList, ModulePage, Section, State, brl, fileSha256, parseCents, rows, rpc, useAction, useModule, useModuleQuery, useOnline } from "@/components/modules/kit";
import { PhotoCompare, type Mark } from "@/components/modules/photo-compare";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select } from "@/components/ui/form";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import type { Tone } from "@/lib/constants";
import { orgPath } from "@/lib/org-path";
import { getSupabase } from "@/lib/supabase/client";
import { isSupabaseEnabled } from "@/lib/supabase/env";
import { PHOTO_SLOTS } from "@/lib/tenant";
import { cn } from "@/lib/utils";

interface Photo { id: string; rental_id: string; stage: "delivery" | "return"; slot: string; path: string; created_at: string }
interface TenantInspection { id: string; rental_id: string; kind: string; photos: { slot: string; path: string }[]; created_at: string }
interface Finding { id: string; rental_id: string; slot: string; description: string; before_path: string | null; after_path: string | null; estimate_cents: number | null; status: string; contest_text: string | null; decision: string | null }
const STATUS: Record<string, [string, Tone]> = { review: ["A conferir", "warning"], proposed: ["Apresentada ao locatário", "info"], contested: ["Contestada", "danger"], accepted: ["Confirmada", "success"], dismissed: ["Descartada", "neutral"] };
const MAX = 12 * 1024 * 1024;

export default function InspectionsPage() {
  const { data } = useAdminData();
  const { clientName, vehicleLabel } = useLookups();
  const { allowed } = useModule("guided_inspection"), deposits = useModule("deposits");
  const online = useOnline();
  const rentals = data!.rentals.filter((r) => r.status !== "cancelled").sort((a, b) => b.startDate.localeCompare(a.startDate));
  const [picked, setPicked] = useState(rentals[0]?.id ?? ""), [slot, setSlot] = useState<string>(PHOTO_SLOTS[0].key), [sending, setSending] = useState("");
  // O arquivo só sai da fila depois de confirmado no servidor: queda de rede não perde nem duplica.
  const [queue, setQueue] = useState<{ key: string; stage: Photo["stage"]; slot: string; rental: string; file: File; error?: string }[]>([]);
  const query = useModuleQuery(async (db) => {
    if (!picked) return { photos: [], sent: [], marks: [], findings: [] };
    const [photos, sent, marks, findings] = await Promise.all([rows<Photo>(db.from("inspection_photos").select("*").eq("rental_id", picked).order("created_at")), rows<TenantInspection>(db.from("tenant_inspections").select("id,rental_id,kind,photos,created_at").eq("rental_id", picked).order("created_at")), rows<Mark>(db.from("photo_marks").select("id,path,x,y,r,label").order("created_at")), rows<Finding>(db.from("inspection_findings").select("*").eq("rental_id", picked).order("created_at"))]);
    return { photos, sent, marks, findings };
  }, { photos: [{ id: "1", rental_id: picked, stage: "delivery", slot: "front", path: "demo/a", created_at: "" }, { id: "2", rental_id: picked, stage: "return", slot: "front", path: "demo/b", created_at: "" }], sent: [], marks: [{ id: "m", path: "demo/b", x: 38, y: 62, r: 6, label: "Risco no para-choque (exemplo)" }], findings: [{ id: "f", rental_id: picked, slot: "front", description: "Risco no para-choque (exemplo)", before_path: "demo/a", after_path: "demo/b", estimate_cents: 18000, status: "review", contest_text: null, decision: null }] } as { photos: Photo[]; sent: TenantInspection[]; marks: Mark[]; findings: Finding[] }, picked);
  const action = useAction(query.reload);
  const { photos, sent, marks, findings } = query.data ?? { photos: [], sent: [], marks: [], findings: [] };
  /** A última foto do ângulo, da equipe ou do aplicativo do locatário. */
  const photo = useMemo(() => (stage: Photo["stage"], s: string) => photos.filter((p) => p.stage === stage && p.slot === s).at(-1)?.path ?? sent.filter((i) => i.kind === stage).at(-1)?.photos.filter((p) => p.slot === s).at(-1)?.path ?? null, [photos, sent]);
  const before = photo("delivery", slot), after = photo("return", slot), missing = (stage: Photo["stage"]) => PHOTO_SLOTS.filter((s) => !photo(stage, s.key)), slotName = (k: string) => PHOTO_SLOTS.find((s) => s.key === k)?.label ?? k;

  const send = async (item: (typeof queue)[number]) => {
    setSending(item.key);
    try {
      if (!isSupabaseEnabled) throw new Error("Demonstração: a foto não é enviada.");
      const ext = item.file.type === "image/png" ? "png" : item.file.type === "image/webp" ? "webp" : "jpg", path = await orgPath(`vistorias/${item.rental}/${item.stage}/${item.key}.${ext}`);
      const { error } = await getSupabase().storage.from("vistorias").upload(path, item.file, { upsert: false, contentType: item.file.type });
      if (error && !/exists|duplicate/i.test(error.message)) throw new Error("A foto não chegou. Ela continua na fila: tente de novo.");
      await rpc("add_inspection_photo", { p_rental: item.rental, p_stage: item.stage, p_slot: item.slot, p_path: path, p_sha: await fileSha256(item.file), p_key: item.key, p_taken: item.file.lastModified ? new Date(item.file.lastModified).toISOString() : null });
      setQueue((q) => q.filter((x) => x.key !== item.key));
      query.reload();
    } catch (e) { setQueue((q) => q.map((x) => (x.key === item.key ? { ...x, error: (e as Error).message } : x))); }
    setSending("");
  };
  const add = (stage: Photo["stage"], file?: File) => {
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return void toast.error("Envie JPG, PNG ou WebP.");
    if (file.size > MAX) return void toast.error("A foto passa de 12 MB.");
    const item = { key: crypto.randomUUID(), stage, slot, rental: picked, file };
    setQueue((q) => [...q, item]); void send(item);
  };
  const step = (f: Finding, a: string, title: string, label: string, estimate = false) => action.open({ title, submit: label, danger: a === "dismiss", initial: { value: f.estimate_cents ? (f.estimate_cents / 100).toFixed(2).replace(".", ",") : "" }, fields: [...(estimate ? [{ name: "value", label: "Orçamento (R$)", type: "money" as const, required: true }] : []), { name: "text", label: a === "contest" ? "O que o locatário disse" : "Justificativa", type: "textarea" as const, required: true }], run: (v) => rpc("save_finding", { p_id: f.id, p: { action: a, text: v.text, ...(estimate ? { estimateCents: parseCents(v.value) } : {}) } }) });

  return (
    <ModulePage module="guided_inspection" tour="inspections" query={query} actions={<Button data-tour="inspections-new" disabled={!picked} onClick={() => action.open({ title: "Novo apontamento", submit: "Registrar", description: `Ângulo: ${slotName(slot)}. Diferença na foto não define culpa: o apontamento começa como “a conferir”.`, fields: [{ name: "description", label: "O que mudou", required: true, wide: true }, { name: "value", label: "Orçamento (R$)", type: "money", hint: "Pode informar depois" }], run: (v) => rpc("save_finding", { p_id: null, p: { rentalId: picked, slot, description: v.description, beforePath: before, afterPath: after, estimateCents: v.value ? parseCents(v.value) : null } }) })}><ClipboardList /> Apontar diferença</Button>}>
      <Select aria-label="Locação" value={picked} onChange={(e) => { setPicked(e.target.value); setQueue([]); }} options={rentals.map((r) => ({ value: r.id, label: `${vehicleLabel(r.vehicleId)} · ${clientName(r.clientId)}` }))} placeholder="Escolha a locação" className="mb-4 max-w-2xl" />
      {picked && query.stale && <p role="status" className="text-sm text-muted">Carregando fotos…</p>}
      {picked && !query.stale && <>
        <div role="tablist" aria-label="Ângulos" className="mb-4 flex gap-1 overflow-x-auto pb-1" data-tour="inspections-angles">{PHOTO_SLOTS.map((s) => { const n = Number(Boolean(photo("delivery", s.key))) + Number(Boolean(photo("return", s.key))); return <button key={s.key} type="button" role="tab" aria-selected={slot === s.key} onClick={() => setSlot(s.key)} className={cn("whitespace-nowrap rounded-xl border px-3 py-2 text-sm", slot === s.key ? "border-magenta bg-magenta/15 font-semibold" : "border-line text-muted hover:text-white")}>{s.label} <span className="tabular-nums text-xs">{n}/2</span></button>; })}</div>
        <Card className="p-4" data-tour="inspections-compare">
          <PhotoCompare key={slot} before={before} after={after} marks={marks} onMark={(path, x, y) => action.open({ title: "Marcar ponto", submit: "Marcar", fields: [{ name: "label", label: "Descrição", required: true, wide: true, maxLength: 160 }], run: (v) => rpc("mark_photo", { p_path: path, p_x: Math.round(x * 10) / 10, p_y: Math.round(y * 10) / 10, p_r: 5, p_label: v.label }) })} />
          <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4">{(["delivery", "return"] as const).map((stage) => <Button key={stage} asChild variant="outline" size="sm"><label className="cursor-pointer"><Camera /> {stage === "delivery" ? "Foto da entrega" : "Foto da devolução"}<input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" className="sr-only" onChange={(e) => { add(stage, e.target.files?.[0]); e.target.value = ""; }} /></label></Button>)}</div>
          {queue.length > 0 && <ul className="mt-3 space-y-2 text-sm" aria-live="polite">{queue.map((q) => <li key={q.key} className="flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2"><span>{slotName(q.slot)} · {q.stage === "delivery" ? "entrega" : "devolução"}</span><span className={q.error ? "text-amber-300" : "text-muted"}>{sending === q.key ? "Enviando…" : (q.error ?? "Na fila")}</span>{q.error && <Button size="sm" variant="ghost" disabled={!online || Boolean(sending)} onClick={() => send(q)}><RefreshCw /> Tentar de novo</Button>}</li>)}</ul>}
          {(missing("delivery").length > 0 || missing("return").length > 0) && <p className="mt-3 text-sm text-muted">Faltam na entrega: {missing("delivery").map((s) => s.label.toLowerCase()).join(", ") || "nada"}. Na devolução: {missing("return").map((s) => s.label.toLowerCase()).join(", ") || "nada"}.</p>}
        </Card>
        <Section title="Apontamentos" tour="inspections-findings"><ItemList empty={{ title: "Nenhuma diferença apontada" }} items={findings.map((f) => ({
          id: f.id, title: `${slotName(f.slot)} · ${f.description}`, detail: <>{f.contest_text && <span className="block text-amber-300">Contestação: {f.contest_text}</span>}{f.decision && <span className="block whitespace-pre-line">{f.decision}</span>}{f.status === "accepted" && <span className="block">Nada é cobrado sozinho. {deposits.on ? "Se for o caso, proponha a retenção em Cauções." : "Se for o caso, lance a cobrança na locação."}</span>}</>, value: brl(f.estimate_cents), state: <State map={STATUS} value={f.status} />,
          actions: allowed("operate") && <>{f.status === "review" && <Button size="sm" onClick={() => step(f, "propose", "Apresentar ao locatário", "Apresentar", true)}>Apresentar</Button>}{f.status === "proposed" && <><Button size="sm" onClick={() => step(f, "accept", "Confirmar apontamento", "Confirmar")}>Confirmar</Button><Button size="sm" variant="outline" onClick={() => step(f, "contest", "Registrar contestação", "Registrar")}>Contestado</Button></>}{f.status === "contested" && <Button size="sm" onClick={() => step(f, "answer", "Responder contestação", "Responder")}>Responder</Button>}{!["accepted", "dismissed"].includes(f.status) && <Button size="sm" variant="ghost" onClick={() => step(f, "dismiss", "Descartar apontamento", "Descartar")}>Descartar</Button>}</>,
        }))} /></Section>
      </>}
      {action.dialog}
    </ModulePage>
  );
}

"use client";

import { FilePlus, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { ItemList, ModulePage, Section, State, rows, rpc, useAction, useModule, useModuleQuery, when } from "@/components/modules/kit";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select } from "@/components/ui/form";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import type { Tone } from "@/lib/constants";
import { contractIssues, diffText } from "@/lib/contract-review";
import { cn, formatDate } from "@/lib/utils";

interface Clause { id: string; code: string; title: string }
interface Version { id: string; clause_id: string; version: number; body: string; status: string; review_note: string | null; approved_at: string | null; active_from: string | null; created_at: string }
interface Amendment { id: string; contract_id: string; number: number; reason: string; body: string; status: string; hash: string; created_at: string }
const STATUS: Record<string, [string, Tone]> = { draft: ["Em elaboração", "neutral"], review: ["Em revisão", "warning"], approved: ["Aprovada", "info"], active: ["Em vigor", "success"], replaced: ["Substituída", "neutral"], rejected: ["Devolvida", "danger"] };

export function Diff({ before, after }: { before: string; after: string }) {
  const parts = useMemo(() => diffText(before, after), [before, after]);
  return <p className="whitespace-pre-wrap text-sm leading-7">{parts.map((p, i) => p.type === "same" ? <span key={i}>{p.text}</span> : p.type === "add" ? <ins key={i} className="rounded bg-emerald-400/20 px-0.5 no-underline"><span className="sr-only">incluído: </span>{p.text}</ins> : <del key={i} className="rounded bg-red-400/20 px-0.5"><span className="sr-only">retirado: </span>{p.text}</del>)}</p>;
}

export default function ClausesPage() {
  const { data } = useAdminData();
  const { clientById } = useLookups();
  const { allowed } = useModule("clause_review");
  const query = useModuleQuery(async (db) => { const [clauses, versions, amendments, accepted] = await Promise.all([rows<Clause>(db.from("clauses").select("id,code,title").order("code")), rows<Version>(db.from("clause_versions").select("*").order("version", { ascending: false })), rows<Amendment>(db.from("contract_amendments").select("*").order("created_at", { ascending: false })), rows<{ reservation_id: string | null; customer_doc: string | null; accepted_snapshot: { price?: { totalCents?: number; dailyCents?: number } } | null }>(db.from("quotes").select("reservation_id,customer_doc,accepted_snapshot").not("accepted_snapshot", "is", null).limit(500)).catch(() => [])]); return { clauses, versions, amendments, accepted }; },
    { clauses: [{ id: "c", code: "7", title: "Multa por atraso (exemplo)" }], versions: [{ id: "v2", clause_id: "c", version: 2, body: "Em caso de atraso, incide multa de 5% e juros de 1% ao mês.", status: "review", review_note: null, approved_at: null, active_from: null, created_at: "" }, { id: "v1", clause_id: "c", version: 1, body: "Em caso de atraso, incide multa de 2% e juros de 1% ao mês.", status: "active", review_note: "Revisada (exemplo)", approved_at: "2026-01-10T12:00:00Z", active_from: "2026-01-11T12:00:00Z", created_at: "" }], amendments: [], accepted: [] } as { clauses: Clause[]; versions: Version[]; amendments: Amendment[]; accepted: { reservation_id: string | null; customer_doc: string | null; accepted_snapshot: { price?: { totalCents?: number; dailyCents?: number } } | null }[] });
  const action = useAction(query.reload);
  const { clauses, versions, amendments, accepted } = query.data ?? { clauses: [], versions: [], amendments: [], accepted: [] }, [open, setOpen] = useState<string | null>(null), [checked, setChecked] = useState("");
  const edit = (c?: Clause, body = "") => action.open({ title: c ? `Nova redação da cláusula ${c.code}` : "Nova cláusula", size: "lg", submit: "Salvar rascunho", description: "Alterar uma cláusula aprovada cria outra versão. Contratos já emitidos não mudam.", initial: { code: c?.code ?? "", title: c?.title ?? "", body }, fields: [{ name: "code", label: "Número ou código", required: true, maxLength: 30 }, { name: "title", label: "Título", required: true }, { name: "body", label: "Texto", type: "textarea", required: true, maxLength: 20000 }], run: (v) => rpc("save_clause", { p_code: v.code, p_title: v.title, p_body: v.body }) });
  const move = (v: Version, a: "submit" | "approve" | "reject" | "activate") => action.open({ title: { submit: "Enviar para revisão", approve: "Aprovar cláusula", reject: "Devolver com ajustes", activate: "Colocar em vigor" }[a], submit: "Confirmar", danger: a === "reject", description: a === "activate" ? "A versão em vigor passa a ser substituída. Leve o texto para o modelo em Configurações, Contratos." : a === "approve" ? "Registre quem revisou. O sistema não substitui o parecer do advogado." : undefined, fields: a === "approve" || a === "reject" ? [{ name: "note", label: "Parecer e responsável", type: "textarea", required: true }] : [], run: (x) => rpc("clause_action", { p_id: v.id, p_action: a, p_note: x.note ?? null }) });
  const pending = data!.contracts.filter((k) => k.status === "pending"), signed = data!.contracts.filter((k) => k.status === "signed"), k = data!.contracts.find((x) => x.id === checked), rental = k && data!.rentals.find((r) => r.id === k.rentalId);
  const proposal = rental && accepted.find((q) => data!.reservations.some((r) => r.id === q.reservation_id && r.clientId === rental.clientId && r.vehicleId === rental.vehicleId))?.accepted_snapshot?.price;
  const issues = k && rental ? contractIssues(k.content, rental, clientById.get(rental.clientId), proposal, k.companySigner ? 2 : 1) : [];

  return (
    <ModulePage module="clause_review" tour="clauses" query={query} actions={<Button data-tour="clauses-new" onClick={() => edit()}><Plus /> Nova cláusula</Button>}>
      <Section title="Biblioteca" tour="clauses-list"><ItemList empty={{ title: "Nenhuma cláusula", description: "Cadastre as cláusulas que passam por revisão. Os modelos atuais continuam valendo." }} items={clauses.map((c) => {
        const all = versions.filter((v) => v.clause_id === c.id), last = all[0], live = all.find((v) => v.status === "active"), prev = live && live.id !== last?.id ? live : all[1];
        return { id: c.id, title: `${c.code} · ${c.title}`, detail: `Versão ${last?.version ?? "—"}${live && live.id !== last?.id ? ` · em vigor: versão ${live.version}` : ""}${last?.review_note ? ` · ${last.review_note}` : ""}`, state: last && <State map={STATUS} value={last.status} />,
          actions: <><Button size="sm" variant="ghost" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>{open === c.id ? "Fechar" : "Comparar"}</Button>{last && <Button size="sm" variant="outline" onClick={() => edit(c, last.body)}>Editar</Button>}{last?.status === "draft" && <Button size="sm" onClick={() => move(last, "submit")}>Enviar para revisão</Button>}{last?.status === "review" && allowed("settings") && <><Button size="sm" onClick={() => move(last, "approve")}>Aprovar</Button><Button size="sm" variant="ghost" onClick={() => move(last, "reject")}>Devolver</Button></>}{last?.status === "approved" && allowed("settings") && <Button size="sm" onClick={() => move(last, "activate")}>Colocar em vigor</Button>}</>,
          extra: open === c.id && last && <Card className="mt-3 p-4"><p className="mb-2 text-sm text-muted">{prev ? `Da versão ${prev.version} para a ${last.version}` : "Primeira versão"}</p><Diff before={prev?.body ?? ""} after={last.body} /></Card> };
      })} /></Section>
      <Section title="Conferir contrato antes de assinar" description="Compara o texto com a locação, o cadastro e a proposta aceita." tour="clauses-check">
        <Select aria-label="Contrato" value={checked} onChange={(e) => setChecked(e.target.value)} options={pending.map((x) => ({ value: x.id, label: `${x.clientName} · emitido em ${x.issuedAt ? when(x.issuedAt) : "—"}` }))} placeholder="Escolha um contrato pendente" className="max-w-xl" />
        {k && <ul className="mt-3 space-y-2 text-sm" aria-live="polite">{issues.length === 0 ? <li className="rounded-xl border border-emerald-400/25 bg-emerald-400/[0.06] px-4 py-3">Nenhuma pendência encontrada nesta conferência. Leia o contrato antes de enviar.</li> : issues.map((i) => <li key={i.code} className={cn("rounded-xl border px-4 py-3", i.blocking ? "border-red-400/30 bg-red-400/[0.07]" : "border-amber-400/25 bg-amber-400/[0.06]")}><p className="font-semibold">{i.blocking ? "Impede o envio: " : "Atenção: "}{i.text}</p><p className="text-muted">{i.fix}</p></li>)}</ul>}
      </Section>
      <Section title="Aditivos" description="O contrato assinado não é alterado: o aditivo é outro documento ligado a ele." action={<Button size="sm" variant="outline" disabled={!signed.length} onClick={() => action.open({ title: "Novo aditivo", size: "lg", submit: "Salvar minuta", fields: [{ name: "contract", label: "Contrato assinado", type: "select", required: true, wide: true, options: signed.map((x) => ({ value: x.id, label: `${x.clientName} · assinado em ${formatDate(x.signedAt?.slice(0, 10))}` })) }, { name: "reason", label: "Motivo", required: true, wide: true }, { name: "body", label: "Texto do aditivo", type: "textarea", required: true, maxLength: 20000 }], run: (v) => rpc("save_amendment", { p_contract: v.contract, p_reason: v.reason, p_body: v.body }) })}><FilePlus /> Aditivo</Button>}>
        <ItemList empty={{ title: "Nenhum aditivo" }} items={amendments.map((a) => ({ id: a.id, title: `Aditivo ${a.number} · ${data!.contracts.find((x) => x.id === a.contract_id)?.clientName ?? "Contrato"}`, detail: <>{a.reason} · {when(a.created_at)}<span className="block break-all text-xs">SHA-256 {a.hash.slice(0, 24)}…</span></>, state: <State map={{ draft: ["Minuta", "warning"], approved: ["Aprovado", "success"], cancelled: ["Cancelado", "neutral"] }} value={a.status} />, actions: a.status === "draft" && allowed("settings") && <Button size="sm" onClick={() => action.open({ title: "Aprovar aditivo", submit: "Aprovar", description: <span className="whitespace-pre-line">{a.body}</span>, run: () => rpc("approve_amendment", { p_id: a.id }) })}>Aprovar</Button> }))} />
      </Section>
      {action.dialog}
    </ModulePage>
  );
}

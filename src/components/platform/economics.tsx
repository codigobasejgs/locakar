"use client";

import { Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import { COST_KINDS, CYCLES_PER_MONTH, quotaSimulation, type platformEconomics } from "@/lib/books";
import { brl } from "@/lib/plans";

type Econ = ReturnType<typeof platformEconomics>;
interface Cost { id: string; month: string; kind: string; organization_id: string | null; cents: number; source: string }
interface Queue { organization_id: string | null; name: string; pending: number; failed: number; uncertain: number; oldest_due: string | null; last_done: string | null }
interface View { econ: Econ; costs: Cost[]; queue: Queue[] | null; orgs: { id: string; name: string; is_internal: boolean; vehicles: number }[] }
type Run = (body: Record<string, unknown>, ok: string) => Promise<boolean>;
const pct = (v: number | null) => (v == null ? "Sem base" : `${v.toLocaleString("pt-BR")}%`);
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" }) : "—");

/** Quanto a plataforma vende, recebe e gasta. Custo não informado aparece como falta, nunca como zero. */
export function PlatformEconomics({ run }: { run: Run }) {
  const [month, setMonth] = useState(() => new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }).slice(0, 7)), [view, setView] = useState<View | null>(null), [error, setError] = useState(""), [cost, setCost] = useState({ kind: "infra", org: "", value: "", source: "" }), [limit, setLimit] = useState("20");
  const load = useCallback(() => fetch(`/api/platform/admin?view=economics&month=${month}`, { cache: "no-store" }).then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || "Não foi possível carregar os números."); setView(j); setError(""); }).catch((e: Error) => setError(e.message)), [month]);
  useEffect(() => { load(); }, [load]);
  const act: Run = async (b, ok) => { const done = await run(b, ok); if (done) await load(); return done; };
  const e = view?.econ, cents = Math.round(Number(cost.value.replace(/\./g, "").replace(",", ".")) * 100), quota = view && Number(limit) > 0 ? quotaSimulation(view.orgs.filter((o) => !o.is_internal).map((o) => ({ name: o.name, used: o.vehicles })), Number(limit)) : null;
  const facts: [string, string, string][] = e ? [
    ["Contratado por mês", brl(e.contractedMrrCents), `Preço contratado de ${e.counts.paying} pagante(s) × ${CYCLES_PER_MONTH.toFixed(4).replace(".", ",")} ciclos de 30 dias por mês.${e.unknownPrice ? ` ${e.unknownPrice} sem preço registrado ficou fora.` : ""}`],
    ["Faturado no mês", brl(e.invoicedCents), "Faturas criadas no mês, menos canceladas e com falha."],
    ["Recebido no mês", brl(e.receivedCents), "Faturas pagas, pela data do pagamento."],
    [e.marginComplete ? "Resultado do mês" : "Resultado parcial", brl(e.marginCents), e.marginComplete ? "Recebido menos custos informados." : `Faltam custos de: ${e.missingCosts.join(", ")}.`],
    ["Teste que virou pagante", pct(e.conversion), `Sobre ${e.conversionBase} teste(s) já encerrado(s).`],
    ["Perda no mês", pct(e.churn), "Pagantes que venceram no mês sem renovar, sobre a base."],
  ] : [];
  return (
    <section className="rounded-2xl border border-line bg-surface p-5" aria-labelledby="econ">
      <div className="flex flex-wrap items-end justify-between gap-3"><div><h2 id="econ" className="text-sm font-semibold">Economia da plataforma</h2><p className="mt-1 text-xs text-muted">Contas internas ficam fora de todos os números.</p></div><Field label="Mês" htmlFor="econ-month"><Input id="econ-month" type="month" value={month} onChange={(x) => x.target.value && setMonth(x.target.value)} /></Field></div>
      {error && <p role="alert" className="mt-3 text-sm text-red-300">{error} <button type="button" className="underline" onClick={load}>Tentar de novo</button></p>}
      {!view && !error && <p role="status" className="mt-3 text-sm text-muted">Carregando…</p>}
      {view && e && <>
        <dl className="mt-4 grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">{facts.map(([k, v, how]) => <div key={k} className="border-t border-line pt-3"><dt className="text-xs text-muted">{k}</dt><dd className="mt-1 font-display text-xl font-semibold tabular-nums">{v}</dd><dd className="mt-1 text-xs text-muted">{how}</dd></div>)}</dl>
        <p className="mt-4 text-sm">{e.counts.trial} em teste · {e.counts.paying} pagante(s) · {e.counts.lost} perdida(s){e.counts.other > 0 && ` · ${e.counts.other} sem classificação`}</p>
        <div className="mt-5 grid gap-6 lg:grid-cols-2">
          <Table caption="Por plano" head={["Plano", "Pagantes", "Teste", "Contratado", "Recebido", "Custo direto"]} rows={e.plans.map((p) => [p.plan, p.paying, p.trial, brl(p.mrrCents), brl(p.receivedCents), brl(p.costCents)])} />
          <Table caption="Por mês de entrada" head={["Entrada", "Começaram", "Pagaram", "Ativas hoje"]} rows={e.cohorts.map((c) => [c.cohort.split("-").reverse().join("/"), c.started, c.converted, c.active])} />
        </div>

        <h3 className="mt-6 text-sm font-semibold">Custos do mês</h3>
        <ul className="mt-2 divide-y divide-line text-sm">{view.costs.length === 0 && <li className="py-2 text-muted">Nenhum custo informado.</li>}{view.costs.map((c) => <li key={c.id} className="flex items-center justify-between gap-3 py-2"><span>{COST_KINDS[c.kind]}{c.organization_id && ` · ${view.orgs.find((o) => o.id === c.organization_id)?.name ?? "locadora"}`}<span className="block text-xs text-muted">Origem: {c.source}</span></span><span className="flex items-center gap-2 tabular-nums">{brl(c.cents)}<Button size="icon" variant="ghost" aria-label={`Remover custo de ${COST_KINDS[c.kind]}`} onClick={() => act({ action: "cost_remove", id: c.id }, "Custo removido.")}><Trash2 /></Button></span></li>)}</ul>
        <form className="mt-3 grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-5" onSubmit={async (x) => { x.preventDefault(); if (await act({ action: "cost_add", month, kind: cost.kind, organizationId: cost.org, cents, source: cost.source }, "Custo registrado.")) setCost({ ...cost, value: "", source: "" }); }}>
          <Field label="Tipo" htmlFor="c-kind"><Select id="c-kind" value={cost.kind} onChange={(x) => setCost({ ...cost, kind: x.target.value })} options={Object.entries(COST_KINDS).map(([value, label]) => ({ value, label }))} /></Field>
          <Field label="Locadora" htmlFor="c-org"><Select id="c-org" value={cost.org} onChange={(x) => setCost({ ...cost, org: x.target.value })} placeholder="Geral" options={view.orgs.map((o) => ({ value: o.id, label: o.name }))} /></Field>
          <Field label="Valor (R$)" htmlFor="c-val" required><Input id="c-val" inputMode="decimal" required value={cost.value} onChange={(x) => setCost({ ...cost, value: x.target.value })} /></Field>
          <Field label="Origem do número" htmlFor="c-src" required><Input id="c-src" required minLength={3} placeholder="Fatura de novembro" value={cost.source} onChange={(x) => setCost({ ...cost, source: x.target.value })} /></Field>
          <Button type="submit" variant="outline" disabled={!(cents >= 0)}>Registrar custo</Button>
        </form>

        <h3 className="mt-6 text-sm font-semibold">Simular limite de veículos</h3>
        <div className="mt-2 flex flex-wrap items-end gap-4"><Field label="Limite por locadora" htmlFor="q-limit" className="w-40"><Input id="q-limit" type="number" min={1} value={limit} onChange={(x) => setLimit(x.target.value)} /></Field>{quota && <p className="flex-1 basis-64 pb-2 text-sm text-muted">Passariam do limite: {quota.over.length ? quota.over.map((o) => `${o.name} (${o.used})`).join(", ") : "nenhuma"}. Perto do limite: {quota.near.length ? quota.near.map((o) => `${o.name} (${o.used})`).join(", ") : "nenhuma"}. Só simulação: os planos vendidos continuam sem mudança.</p>}</div>

        <h3 className="mt-6 text-sm font-semibold">Contas internas</h3>
        <p className="mt-1 text-xs text-muted">Marque as locadoras de teste ou da própria plataforma.</p>
        <ul className="mt-2 flex flex-wrap gap-2">{view.orgs.map((o) => <li key={o.id}><Button size="sm" variant={o.is_internal ? "primary" : "outline"} aria-pressed={o.is_internal} onClick={() => act({ action: "internal", organizationId: o.id, internal: !o.is_internal }, o.is_internal ? `${o.name} voltou aos números.` : `${o.name} saiu dos números.`)}>{o.name}{o.is_internal && " · interna"}</Button></li>)}</ul>

        <h3 className="mt-6 text-sm font-semibold">Fila de avisos</h3>
        {!view.queue ? <p className="mt-2 text-sm text-amber-300">Não foi possível ler a fila.</p> : view.queue.length === 0 ? <p className="mt-2 text-sm text-muted">Nenhum envio registrado ainda.</p> : <ul className="mt-2 divide-y divide-line text-sm">{view.queue.map((q) => <li key={q.organization_id ?? "p"} className="flex flex-wrap items-center justify-between gap-2 py-2"><span>{q.name}<span className="block text-xs text-muted">Atraso mais antigo: {when(q.oldest_due)} · último concluído: {when(q.last_done)}</span></span><span className="flex gap-2"><Badge tone={q.pending ? "warning" : "neutral"}>{q.pending} na fila</Badge>{q.failed > 0 && <Badge tone="danger">{q.failed} com falha</Badge>}{q.uncertain > 0 && <Badge tone="warning">{q.uncertain} sem confirmação</Badge>}</span></li>)}</ul>}
      </>}
    </section>
  );
}

function Table({ caption, head, rows }: { caption: string; head: string[]; rows: (string | number)[][] }) {
  return (
    <div className="overflow-x-auto"><table className="w-full text-left text-xs tabular-nums"><caption className="pb-2 text-left text-sm font-semibold">{caption}</caption><thead className="text-muted"><tr>{head.map((h) => <th key={h} scope="col" className="border-b border-line py-2 pr-3 font-semibold">{h}</th>)}</tr></thead><tbody className="divide-y divide-line">{rows.map((r) => <tr key={r[0]}>{r.map((c, i) => <td key={i} className="py-2 pr-3">{c}</td>)}</tr>)}{!rows.length && <tr><td colSpan={head.length} className="py-3 text-muted">Sem dados.</td></tr>}</tbody></table></div>
  );
}

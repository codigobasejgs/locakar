"use client";

import { ArrowRight, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { rows, rpc, useAction, useModuleQuery, when } from "@/components/modules/kit";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { useAdminData } from "@/hooks/use-admin-data";
import { useOrganization } from "@/hooks/use-organization";
import { moduleOn } from "@/lib/modules";
import { nextActions, sortActions, type NextAction } from "@/lib/next-actions";
import { can } from "@/lib/permissions";
import { cn, formatCurrency, formatDate, todaySP } from "@/lib/utils";

const FILTERS = { all: "Tudo", operation: "Operação", finance: "Financeiro", legal: "Jurídico" } as const;
const TONE: Record<string, string> = { danger: "bg-red-400", warning: "bg-amber-400", info: "bg-sky-400" };
const day = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
const hour = (iso: string) => new Date(iso).toLocaleTimeString("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" });

/** Primeira coisa do painel: o que fazer agora, em ordem de prazo. Os módulos ligados entram na mesma fila. */
export function NextActions() {
  const { data } = useAdminData(), { modules, role } = useOrganization(), today = todaySP(), finance = can(role ?? undefined, "finance"), operate = can(role ?? undefined, "operate");
  const [filter, setFilter] = useState<keyof typeof FILTERS>("all"), [all, setAll] = useState(false);
  const on = (k: Parameters<typeof moduleOn>[1]) => moduleOn(modules, k), key = ["team_inbox", "quotes", "reconciliation", "fine_protocol"].filter((k) => on(k as "quotes")).join() + String(finance);
  // Falha de um módulo não esconde a fila principal: a fonte que não respondeu é avisada.
  const extra = useModuleQuery(async (db) => {
    const missing: string[] = [], safe = async <T,>(label: string, use: boolean, q: () => Promise<T[]>) => { if (!use) return []; try { return await q(); } catch { missing.push(label); return [] as T[]; } };
    const [tasks, quotes, moves, steps] = await Promise.all([
      safe("tarefas", on("team_inbox"), () => rows<{ id: string; title: string; due_at: string; next_action: string | null; assignee: string | null }>(db.from("team_tasks").select("id,title,due_at,next_action,assignee").in("status", ["open", "doing", "waiting"]).not("due_at", "is", null).lte("due_at", new Date(Date.now() + 864e5).toISOString()).order("due_at").limit(30))),
      safe("cotações", on("quotes") && operate, () => rows<{ id: string; number: number; customer_name: string; status: string; deposit_cents: number; updated_at?: string; created_at: string }>(db.from("quotes").select("id,number,customer_name,status,deposit_cents,created_at").in("status", ["requested", "awaiting_deposit", "accepted", "review"]).order("created_at").limit(30))),
      safe("conciliação", on("reconciliation") && finance, () => rows<{ id: string; status: string; gross_cents: number; diff_cents: number | null; occurred_on: string; payer: string | null }>(db.from("provider_movements").select("id,status,gross_cents,diff_cents,occurred_on,payer").in("status", ["pending", "diverged", "excess"]).order("occurred_on").limit(30))),
      safe("multas", on("fine_protocol") && operate, () => rows<{ id: string; kind: string; due_on: string; fine_id: string }>(db.from("fine_steps").select("id,kind,due_on,fine_id").in("status", ["open", "ready"]).not("due_on", "is", null).lte("due_on", day(new Date(Date.now() + 5 * 864e5).toISOString())).order("due_on").limit(30))),
    ]);
    const team = tasks.some((t) => t.assignee) ? await rpc<{ user_id: string; email: string }[]>("team_members").catch(() => []) : [];
    const list: NextAction[] = [
      ...tasks.map((t): NextAction => ({ id: `task-${t.id}`, area: "operation", tone: day(t.due_at) < today ? "danger" : "warning", title: t.title, detail: t.next_action || "Tarefa da equipe", due: day(t.due_at), time: hour(t.due_at), who: t.assignee ? team.find((m) => m.user_id === t.assignee)?.email : undefined, href: "/admin/tarefas", action: "Abrir tarefa" })),
      ...quotes.map((q): NextAction => ({ id: `quote-${q.id}`, area: "operation", tone: q.status === "review" ? "danger" : "warning", title: { requested: "Cotação sem preço", awaiting_deposit: "Conferir sinal", accepted: "Confirmar reserva", review: "Cotação aceita sem carro livre" }[q.status]!, detail: `${q.customer_name}, cotação ${q.number}`, due: day(q.created_at), cents: q.status === "awaiting_deposit" ? q.deposit_cents : undefined, href: "/admin/cotacoes", action: "Decidir" })),
      ...moves.map((m): NextAction => ({ id: `move-${m.id}`, area: "finance", tone: m.status === "pending" ? "info" : "warning", title: { pending: "Recebimento sem parcela", diverged: "Recebimento divergente", excess: "Pagamento a mais" }[m.status]!, detail: m.payer || "Pagador não informado", due: m.occurred_on, cents: m.status === "diverged" && m.diff_cents ? Math.abs(m.diff_cents) : m.gross_cents, href: "/admin/conciliacao", action: "Conferir" })),
      ...steps.map((s): NextAction => ({ id: `step-${s.id}`, area: "legal", tone: s.due_on < today ? "danger" : "warning", title: { confirm_driver: "Confirmar condutor", indicate_driver: "Indicar condutor", defense: "Enviar defesa", appeal: "Enviar recurso", payment: "Pagar multa", proof: "Guardar comprovante" }[s.kind] ?? "Andamento da multa", detail: `Auto ${data?.fines.find((f) => f.id === s.fine_id)?.noticeNumber ?? ""}`, due: s.due_on, href: "/admin/autuacoes", action: "Atualizar" })),
    ];
    return { list, missing };
  }, { list: [{ id: "x1", area: "finance", tone: "warning", title: "Recebimento divergente", detail: "Pagador de exemplo", due: today, cents: 4_350, who: "financeiro@exemplo.com", href: "/admin/conciliacao", action: "Conferir" }], missing: [] } as { list: NextAction[]; missing: string[] }, key);
  const items = useMemo(() => { const steps = new Set((extra.data?.list ?? []).filter((x) => x.id.startsWith("step-")).map((x) => x.detail)); return sortActions([...(data ? nextActions(data, today) : []).filter((a) => !(a.id.startsWith("fine-") && [...steps].some((d) => a.detail.startsWith(`${d},`)))), ...(extra.data?.list ?? [])]).filter((a) => finance || a.area !== "finance"); }, [data, today, extra.data, finance]);
  const shown = items.filter((a) => filter === "all" || a.area === filter), visible = all ? shown : shown.slice(0, 6), late = items.filter((a) => a.tone === "danger").length;

  return (
    <Card className="mb-6" data-tour="dashboard-next">
      <CardHeader title="Próximas ações" description={items.length ? `${items.length} para resolver${late ? `, ${late} com urgência` : ""}` : "Nada pendente agora"} action={<div role="group" aria-label="Filtrar ações" className="flex flex-wrap gap-1">{(Object.keys(FILTERS) as (keyof typeof FILTERS)[]).filter((k) => k !== "finance" || finance).map((k) => <Button key={k} size="sm" variant={filter === k ? "outline" : "ghost"} aria-pressed={filter === k} onClick={() => { setFilter(k); setAll(false); }}>{FILTERS[k]}</Button>)}</div>} />
      {shown.length === 0 ? <p className="px-5 py-6 text-sm text-muted">Nenhuma ação {filter === "all" ? "pendente. Devoluções, entregas, atrasos e divergências aparecem aqui." : `pendente em ${FILTERS[filter].toLowerCase()}.`}</p> : (
        <ul className="divide-y divide-line">
          {visible.map((a) => (
            <li key={a.id}><Link href={a.href} className="group grid gap-x-4 gap-y-1 px-4 py-3 hover:bg-white/[0.03] sm:grid-cols-[1fr_auto_auto] sm:items-center sm:px-5">
              <span className="flex min-w-0 gap-3"><span aria-hidden className={cn("mt-2 size-2 shrink-0 rounded-full", TONE[a.tone])} /><span className="min-w-0"><span className="block font-medium">{a.title}</span><span className="block break-words text-sm text-muted">{a.detail}{a.who && ` · ${a.who}`}</span></span></span>
              <span className="pl-5 text-sm tabular-nums sm:pl-0 sm:text-right">{a.cents != null && <span className="font-semibold">{formatCurrency(a.cents / 100)} </span>}<span className={cn("text-muted sm:block", a.due < today && "text-red-300")}>{a.due < today ? "desde " : ""}{a.due === today ? "hoje" : formatDate(a.due)}{a.time ? ` às ${a.time.slice(0, 5)}` : ""}</span></span>
              <span className="inline-flex items-center gap-1 pl-5 text-sm font-semibold text-brand-soft sm:w-36 sm:justify-end sm:pl-0">{a.action} <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden /></span>
            </Link></li>
          ))}
        </ul>
      )}
      {shown.length > 6 && <div className="border-t border-line p-2 text-center"><Button size="sm" variant="ghost" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Mostrar menos" : `Mostrar mais ${shown.length - 6}`}</Button></div>}
      {Boolean(extra.data?.missing.length) && <p role="status" className="border-t border-line px-5 py-2 text-sm text-amber-300">Não foi possível ler: {extra.data!.missing.join(", ")}. <button type="button" className="underline" onClick={extra.reload}>Tentar de novo</button></p>}
    </Card>
  );
}

interface Job { id: string; kind: string; status: "failed" | "uncertain"; last_error: string | null; created_at: string; attempts: number }
interface Overview { pending: number; scheduled: number; running: number; failed: number; uncertain: number; doneToday: number; oldestDue: string | null; nextRetry: string | null; lastDone: string | null }
const KIND: Record<string, string> = { "alerts.plan": "Preparar avisos do dia", "alerts.client": "Aviso ao locatário", "alerts.digest": "Resumo diário da equipe", "alerts.charge": "Cobrança do dia" };

/** Saúde dos avisos automáticos: o que atrasou, o que falhou e quando tenta de novo. "Sem confirmação" nunca é repetido sozinho. */
export function JobsStatus() {
  const { role } = useOrganization(), operate = can(role ?? undefined, "operate") || can(role ?? undefined, "finance");
  const q = useModuleQuery<{ o: Overview; bad: Job[] } | null>(async (db) => { const [o, bad] = await Promise.all([rpc<Overview>("jobs_overview"), rows<Job>(db.from("jobs").select("id,kind,status,last_error,created_at,attempts").in("status", ["failed", "uncertain"]).order("created_at", { ascending: false }).limit(20))]); return { o, bad }; },
    { o: { pending: 0, scheduled: 1, running: 0, failed: 1, uncertain: 1, doneToday: 14, oldestDue: null, nextRetry: null, lastDone: null }, bad: [{ id: "1", kind: "alerts.client", status: "failed", last_error: "Número sem WhatsApp (exemplo)", created_at: "2026-12-28T11:00:00Z", attempts: 4 }, { id: "2", kind: "alerts.client", status: "uncertain", last_error: "O provedor não respondeu a tempo (exemplo)", created_at: "2026-12-28T11:02:00Z", attempts: 1 }] });
  const action = useAction(q.reload);
  if (!operate || q.loading) return null;
  if (q.error || !q.data?.o) return <Card className="mt-6 p-4 text-sm"><p role="status">Não foi possível ler o estado dos avisos automáticos. <button type="button" className="underline" onClick={q.reload}>Tentar de novo</button></p></Card>;
  const { o, bad } = q.data;
  return (
    <Card className="mt-6" data-tour="dashboard-jobs">
      <CardHeader title="Avisos automáticos" description={`${o.doneToday} concluído(s) hoje · ${o.pending} na fila · ${o.scheduled} aguardando nova tentativa`} action={<Button size="sm" variant="ghost" onClick={q.reload}><RefreshCw /> Atualizar</Button>} />
      <div className="px-4 pb-4 text-sm sm:px-5">
        <p className="py-2 text-muted">{o.oldestDue ? <span className="text-amber-300">Atraso mais antigo: desde {when(o.oldestDue)}. </span> : "Nenhum aviso atrasado. "}{o.nextRetry && `Próxima tentativa: ${when(o.nextRetry)}. `}{o.lastDone && `Último concluído: ${when(o.lastDone)}.`}</p>
        {bad.length > 0 && <ul className="divide-y divide-line border-t border-line">{bad.map((j) => <li key={j.id} className="flex flex-wrap items-center justify-between gap-3 py-3"><div className="min-w-0 flex-1 basis-64"><p className="font-medium">{KIND[j.kind] ?? "Envio automático"}: {j.status === "failed" ? "falhou" : "sem confirmação de entrega"}</p><p className="break-words text-muted">{when(j.created_at)} · {j.attempts} tentativa(s){j.last_error && ` · ${j.last_error}`}</p></div>
          <div className="flex gap-2"><Button size="sm" variant="outline" onClick={() => action.open({ title: "Enviar de novo", submit: "Enviar de novo", description: j.status === "uncertain" ? "Este aviso pode já ter chegado. Se você enviar de novo, a pessoa pode receber duas vezes." : "O aviso volta para a fila agora.", run: () => rpc("resolve_job", { p_id: j.id, p_action: "retry", p_confirm: true }) })}>Enviar de novo</Button><Button size="sm" variant="ghost" onClick={() => action.open({ title: "Encerrar sem enviar", danger: true, submit: "Encerrar", description: "O aviso não será mais enviado.", run: () => rpc("resolve_job", { p_id: j.id, p_action: "cancel" }) })}>Encerrar</Button></div></li>)}</ul>}
      </div>
      {action.dialog}
    </Card>
  );
}

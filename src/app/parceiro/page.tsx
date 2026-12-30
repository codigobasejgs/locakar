"use client";

import { ArrowLeft, LogOut } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Toaster } from "sonner";
import { CaseDownloads, CaseTimeline, type Timeline } from "@/components/modules/case-view";
import { State, brl, ownRpc, rpcRows, when } from "@/components/modules/kit";
import { PublicError, PublicLoading, PublicMessage, PublicShell } from "@/components/public/shell";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { getSupabase } from "@/lib/supabase/client";
import { isSupabaseEnabled } from "@/lib/supabase/env";
import { formatDate, monthLabel } from "@/lib/utils";

interface Case { id: string; number: number; title: string; status: string; scopes: string[]; expires_at: string; organization: string }
interface Statement { owner: string; organization: string; periods: { month: string; status: string; paidAt: string | null; totalCents: number; lines: { date: string; plate: string | null; source: string; baseCents: number | null; percent: number | null; cents: number; adjustment: boolean }[] | null }[] }
const SOURCE: Record<string, string> = { revenue: "Recebimento", expense: "Despesa", adjustment: "Ajuste" };
const INVITE = "convite-parceiro";
const keep = (v?: string | null) => { try { if (v === null) sessionStorage.removeItem(INVITE); else if (v) sessionStorage.setItem(INVITE, v); return sessionStorage.getItem(INVITE); } catch { return v ?? null; } };

/** Área de quem não é da equipe: advogado vê os casos liberados; proprietário de veículo vê o próprio extrato. */
export default function PartnerPage() {
  const [email, setEmail] = useState<string | null | undefined>(undefined), [view, setView] = useState<{ cases: Case[]; statements: Statement[] } | null>(null), [open, setOpen] = useState<{ c: Case; t: Timeline } | null>(null), [notice, setNotice] = useState(""), [error, setError] = useState(""), [busy, setBusy] = useState(false), [create, setCreate] = useState(false);
  const load = useCallback(async () => {
    if (!isSupabaseEnabled) return setEmail(null);
    const url = new URL(window.location.href), fresh = url.searchParams.get("convite");
    if (fresh) { keep(fresh); url.searchParams.delete("convite"); window.history.replaceState(null, "", url); }
    const { data } = await getSupabase().auth.getUser(); setEmail(data.user?.email ?? null);
    if (!data.user) return;
    const invite = keep();
    if (invite) { try { await ownRpc("claim_partner_invite", { p_token: invite }); setNotice("Acesso liberado."); keep(null); } catch (e) { setNotice((e as Error).message); if (/inválido/i.test((e as Error).message)) keep(null); } }
    try { const [cases, statements] = await Promise.all([rpcRows<Case>("my_cases"), ownRpc<Statement[]>("my_owner_statement")]); setView({ cases, statements: statements ?? [] }); setError(""); } catch (e) { setError((e as Error).message); }
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- sessão e dados vêm do navegador
  useEffect(() => { void load(); }, [load]);
  const enter = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault(); const f = new FormData(e.currentTarget), cred = { email: String(f.get("email")).trim(), password: String(f.get("password")) }; setBusy(true); setError(""); setNotice("");
    const auth = getSupabase().auth, { data, error: err } = create ? await auth.signUp({ ...cred, options: { emailRedirectTo: `${window.location.origin}/parceiro` } }) : await auth.signInWithPassword(cred);
    if (err) setError(create ? "Não foi possível criar a conta. Se ela já existe, escolha Entrar." : "E-mail ou senha incorretos, ou e-mail ainda não confirmado.");
    else if (create && !data.session) { setNotice("Enviamos um link de confirmação. Confirme o e-mail e volte pelo convite recebido."); setCreate(false); } else await load();
    setBusy(false);
  };
  const show = async (c: Case) => { setError(""); try { setOpen({ c, t: await ownRpc<Timeline>("case_timeline", { p_case: c.id }) }); } catch (e) { setError((e as Error).message); } };

  return (
    <PublicShell label="Área do parceiro" brand={{ name: "Frota Easy" }}>
      <Toaster theme="dark" position="top-center" />
      {!isSupabaseEnabled ? <PublicMessage title="Área do parceiro" text="Na demonstração não há acesso externo. No sistema, advogados e proprietários entram com o convite da locadora." /> : email === undefined ? <PublicLoading label="Verificando acesso" /> : email === null ? (
        <form onSubmit={enter} className="mx-auto max-w-sm space-y-4">
          <h1 className="font-display text-2xl font-semibold">{create ? "Criar acesso" : "Entrar"}</h1>
          <p className="text-sm text-muted">Use o e-mail que a locadora cadastrou e o link de convite que ela enviou.</p>
          <Field label="E-mail" htmlFor="p-email" required><Input id="p-email" name="email" type="email" className="h-11" required autoComplete="username" /></Field>
          <Field label="Senha" htmlFor="p-pass" required hint={create ? "Pelo menos 8 caracteres" : undefined}><Input id="p-pass" name="password" type="password" className="h-11" required minLength={create ? 8 : undefined} autoComplete={create ? "new-password" : "current-password"} /></Field>
          {error && <PublicError>{error}</PublicError>}{notice && <p role="status" className="text-sm text-amber-300">{notice}</p>}
          <Button type="submit" size="lg" className="w-full" disabled={busy}>{busy ? "Aguarde…" : create ? "Criar acesso" : "Entrar"}</Button>
          <Button variant="ghost" className="w-full" onClick={() => { setCreate(!create); setError(""); }}>{create ? "Já tenho acesso" : "Primeiro acesso? Criar senha"}</Button>
        </form>
      ) : open ? <>
        <Button variant="ghost" size="sm" onClick={() => setOpen(null)}><ArrowLeft /> Voltar</Button>
        <div className="my-4 flex flex-wrap items-center justify-between gap-3"><div><h1 className="font-display text-2xl font-semibold">{open.c.title}</h1><p className="text-sm text-muted">Caso {open.c.number} · {open.c.organization} · acesso até {when(open.c.expires_at)}</p></div>{open.c.scopes.includes("export") && <div className="flex flex-wrap gap-2"><CaseDownloads id={open.c.id} /></div>}</div>
        <CaseTimeline data={open.t} />
      </> : <>
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3"><p className="text-sm text-muted">Você entrou como {email}</p><Button size="sm" variant="ghost" onClick={async () => { await getSupabase().auth.signOut(); setView(null); setEmail(null); setNotice(""); }}><LogOut /> Sair</Button></div>
        {notice && <p role="status" className="mb-4 text-sm text-amber-300">{notice}</p>}{error && <PublicError>{error}</PublicError>}
        {!view && !error ? <PublicLoading label="Carregando" /> : view && !view.cases.length && !view.statements.length ? <PublicMessage title="Nenhum acesso ativo" text="Abra o link de convite enviado pela locadora com este mesmo e-mail. Acessos vencidos ou encerrados deixam de aparecer." /> : view && <>
          {view.cases.length > 0 && <section><h1 className="font-display text-2xl font-semibold">Casos</h1><ul className="mt-3 divide-y divide-line">{view.cases.map((c) => <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-3"><div><p className="font-semibold">{c.title}</p><p className="text-sm text-muted">Caso {c.number} · {c.organization} · até {when(c.expires_at)}</p></div><Button size="sm" variant="outline" onClick={() => show(c)}>Abrir</Button></li>)}</ul></section>}
          {view.statements.map((s, i) => <section key={i} className="mt-8"><h1 className="font-display text-2xl font-semibold">Extrato de {s.owner}</h1><p className="text-sm text-muted">{s.organization}</p>{s.periods.length === 0 ? <p className="mt-3 text-sm">Nenhum repasse aprovado ainda.</p> : s.periods.map((p) => <details key={p.month} className="mt-3 rounded-2xl border border-line p-4"><summary className="flex cursor-pointer flex-wrap items-center justify-between gap-2"><span className="font-semibold">{monthLabel(p.month.slice(0, 7))}</span><span className="flex items-center gap-3 tabular-nums">{brl(p.totalCents)} <State map={{ approved: ["A pagar", "warning"], paid: [p.paidAt ? `Pago em ${formatDate(p.paidAt)}` : "Pago", "success"] }} value={p.status} /></span></summary><div className="mt-3 overflow-x-auto"><table className="w-full min-w-[32rem] text-sm tabular-nums"><thead className="text-left text-muted"><tr>{["Data", "Placa", "Origem", "Base", "%", "Valor"].map((h) => <th key={h} className="py-2 pr-3 font-semibold">{h}</th>)}</tr></thead><tbody className="divide-y divide-line">{(p.lines ?? []).map((l, j) => <tr key={j}><td className="py-2 pr-3">{formatDate(l.date)}</td><td className="pr-3">{l.plate ?? "—"}</td><td className="pr-3">{l.adjustment ? "Ajuste" : SOURCE[l.source] ?? l.source}</td><td className="pr-3">{brl(l.baseCents)}</td><td className="pr-3">{l.percent ?? "—"}</td><td>{brl(l.cents)}</td></tr>)}</tbody></table></div></details>)}</section>)}
        </>}
      </>}
    </PublicShell>
  );
}

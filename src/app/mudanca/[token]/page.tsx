"use client";

import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { PublicError, PublicLoading, PublicMessage, PublicShell } from "@/components/public/shell";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input } from "@/components/ui/form";
import { formatCurrency } from "@/lib/utils";

interface Change { kind: "swap" | "extension"; status: string; terms: string; hash: string; chargeCents: number; expiresAt: string; fromVehicle: string; toVehicle: string | null; customerName: string; org: { name: string; logo: string | null; primary: string | null; whatsapp: string | null } }
const DONE: Record<string, [string, string, "ok" | "info" | "warn"]> = {
  accepted: ["Mudança aceita", "A locadora vai aplicar a mudança. Até lá, continua valendo o combinado anterior.", "ok"], applied: ["Mudança em vigor", "Sua locação já foi atualizada.", "ok"],
  refused: ["Mudança recusada", "Nada mudou na sua locação.", "info"], expired: ["O prazo desta proposta terminou", "Nada mudou na sua locação. Fale com a locadora se ainda precisar da mudança.", "warn"], cancelled: ["Proposta cancelada", "Nada mudou na sua locação.", "info"],
};

/** Troca de carro ou extensão: o locatário lê o texto exato e responde. O contrato original não é alterado. */
export default function ChangePage() {
  const { token } = useParams<{ token: string }>();
  const [c, setC] = useState<Change | null | undefined>(undefined), [failed, setFailed] = useState(false), [name, setName] = useState(""), [read, setRead] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const load = useCallback(async () => { try { const r = await fetch(`/api/public/change?token=${encodeURIComponent(token)}`, { cache: "no-store" }); if (r.status === 404) setC(null); else if (r.ok) setC(await r.json()); else throw new Error(); setFailed(false); } catch { setFailed(true); } }, [token]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- carga inicial pela API pública
  useEffect(() => { void load(); }, [load]);
  const answer = async (accept: boolean) => {
    setError(""); if (name.trim().length < 5) return setError("Informe seu nome completo."); if (accept && !read) return setError("Confirme que leu a mudança.");
    setBusy(true);
    try { const r = await fetch("/api/public/change", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, accept, name }) }), j = await r.json().catch(() => ({})); if (!r.ok) setError(j.error ?? "Não foi possível registrar. Tente de novo."); await load(); } catch { setError("Você está sem internet. Tente de novo quando voltar."); }
    setBusy(false);
  };
  const done = c && c.status !== "proposed" ? DONE[c.status] ?? DONE.cancelled : null;
  return (
    <PublicShell brand={c?.org} label="Mudança na locação">
      {failed && !c ? <PublicMessage title="Sem conexão" text="Não foi possível carregar a proposta." tone="warn"><Button className="mt-4" onClick={load}>Tentar de novo</Button></PublicMessage> : c === undefined ? <PublicLoading label="Carregando a proposta" /> : !c ? <PublicMessage title="Proposta não encontrada" text="Confira o link recebido ou fale com a locadora." /> : <>
        {done ? <PublicMessage title={done[0]} text={done[1]} tone={done[2]} /> : <h1 className="font-display text-2xl font-semibold text-balance">{c.customerName}, {c.kind === "swap" ? `confirme a troca de ${c.fromVehicle} por ${c.toVehicle}` : `confirme a extensão da locação do ${c.fromVehicle}`}</h1>}
        <article className="mt-5 whitespace-pre-wrap rounded-2xl border border-line bg-panel p-5 text-sm leading-7">{c.terms}</article>
        <p className="mt-3 text-sm">{c.chargeCents > 0 ? <>Valor adicional: <strong className="tabular-nums">{formatCurrency(c.chargeCents / 100)}</strong></> : "Sem valor adicional."}</p>
        <p className="mt-1 break-all text-xs text-muted">Código de integridade (SHA-256): {c.hash}</p>
        {!done && <form className="mt-6 space-y-4 rounded-2xl border border-line bg-panel p-5 sm:p-6" onSubmit={(e) => { e.preventDefault(); void answer(true); }}>
          <p className="text-sm text-muted">Responda até {new Date(c.expiresAt).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "long", timeStyle: "short" })}. Sem resposta, nada muda.</p>
          <Field label="Nome completo" htmlFor="m-name" required><Input id="m-name" className="h-11" required minLength={5} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Checkbox label="Li e concordo com esta mudança" checked={read} onChange={(e) => setRead(e.target.checked)} />
          {error && <PublicError>{error}</PublicError>}
          <div className="flex flex-wrap gap-3"><Button type="submit" size="lg" disabled={busy || !read}>{busy ? "Registrando…" : "Aceitar mudança"}</Button><Button size="lg" variant="outline" disabled={busy} onClick={() => answer(false)}>Recusar</Button></div>
        </form>}
      </>}
    </PublicShell>
  );
}

"use client";

import { Copy } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { PublicError, PublicLoading, PublicMessage, PublicShell } from "@/components/public/shell";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input } from "@/components/ui/form";
import { formatCurrency, isValidDoc, docKind, maskCpfCnpj } from "@/lib/utils";

interface Price { group: string; days: number; dailyCents: number; baseCents: number; totalCents: number; extrasCents: number; kmPerDay: number | null; extraKmCents: number | null; extras: { id: string; name: string; total: number }[] }
interface Quote { number: number; status: string; version: number; price: Price | null; depositCents: number; expiresAt: string | null; startAt: string; endAt: string; customerName: string; group: string; unit: { name: string; address: string | null; city: string | null; timezone: string } | null; holdUntil: string | null; depositPaid: boolean; org: { slug: string; name: string; logo: string | null; primary: string | null; whatsapp: string | null } }
const money = (c: number) => formatCurrency(c / 100);

export default function QuoteTokenPage() {
  const { token } = useParams<{ token: string }>();
  const [data, setData] = useState<{ quote: Quote; pix: string | null } | null | undefined>(undefined), [failed, setFailed] = useState(""), [form, setForm] = useState({ name: "", document: "", accepted: false }), [busy, setBusy] = useState(false), [error, setError] = useState(""), [copied, setCopied] = useState(false);
  const load = useCallback(async () => {
    try { const r = await fetch(`/api/public/quote?token=${encodeURIComponent(token)}`, { cache: "no-store" }), j = await r.json(); if (r.status === 404) setData(null); else if (!r.ok) throw new Error(j.error); else { setData(j); setFailed(""); } }
    catch { setFailed("Não foi possível carregar a proposta. Verifique a internet e tente de novo."); }
  }, [token]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- carga inicial pela API pública
  useEffect(() => { void load(); }, [load]);
  const q = data?.quote, tz = q?.unit?.timezone ?? "America/Sao_Paulo", at = (iso: string) => new Date(iso).toLocaleString("pt-BR", { timeZone: tz, weekday: "short", day: "2-digit", month: "long", hour: "2-digit", minute: "2-digit" });
  const accept = async (e: React.FormEvent) => {
    e.preventDefault(); setError("");
    const kind = docKind(form.document); if (!kind || !isValidDoc(form.document, kind)) return setError("Confira o CPF ou CNPJ.");
    setBusy(true);
    try { const r = await fetch("/api/public/quote", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, version: q!.version, ...form }) }), j = await r.json().catch(() => ({})); if (!r.ok) setError(j.error ?? "Não foi possível aceitar. Tente de novo."); await load(); }
    catch { setError("Você está sem internet. Tente de novo quando voltar: aceitar duas vezes não cria duas reservas."); }
    setBusy(false);
  };

  return (
    <PublicShell brand={q?.org} label={q ? `Cotação ${q.number}` : "Cotação"} question={q ? `Olá! Tenho uma dúvida sobre a cotação ${q.number}.` : undefined}>
      {failed && !q ? <PublicMessage title="Sem conexão com a proposta" text={failed} tone="warn"><Button className="mt-4" onClick={load}>Tentar de novo</Button></PublicMessage> : data === undefined ? <PublicLoading label="Carregando a proposta" /> : !q ? <PublicMessage title="Proposta não encontrada" text="O link pode estar incompleto. Confira a mensagem que você recebeu ou fale com a locadora." /> : <>
        {q.status === "requested" && <PublicMessage title={`Pedido recebido, ${q.customerName}`} text="A locadora vai conferir e enviar o preço por aqui. Guarde este link: a proposta aparece nesta mesma página." />}
        {q.status === "awaiting_deposit" && <PublicMessage tone="warn" title={q.depositPaid ? "Sinal recebido" : q.holdUntil ? "Vaga retida: falta o sinal" : "O prazo da vaga terminou"} text={q.depositPaid ? "A locadora está finalizando a sua reserva." : q.holdUntil ? `Pague ${money(q.depositCents)} até ${at(q.holdUntil)} para garantir a vaga. A equipe confere o pagamento e confirma a reserva.` : "Ainda dá para reservar se houver carro livre. Fale com a locadora antes de pagar."}>
          {!q.depositPaid && q.holdUntil && (data!.pix ? <div className="mt-5"><p className="text-sm font-semibold">Pix copia e cola</p><p className="mt-2 max-h-28 overflow-y-auto break-all rounded-xl bg-black/30 p-3 font-mono text-xs">{data!.pix}</p><Button className="mt-3" onClick={async () => { await navigator.clipboard.writeText(data!.pix!); setCopied(true); }}><Copy /> <span aria-live="polite">{copied ? "Código copiado" : "Copiar código"}</span></Button></div> : <p className="mt-3 text-sm">Fale com a locadora para receber os dados de pagamento.</p>)}
        </PublicMessage>}
        {q.status === "accepted" && <PublicMessage tone="ok" title="Proposta aceita" text="Sua vaga está retida. A locadora vai confirmar a reserva." />}
        {q.status === "confirmed" && <PublicMessage tone="ok" title="Reserva confirmada" text={`Retire em ${at(q.startAt)}${q.unit ? `, em ${[q.unit.name, q.unit.address, q.unit.city].filter(Boolean).join(", ")}` : ""}. Leve a CNH e o documento usado aqui.`} />}
        {q.status === "review" && <PublicMessage tone="warn" title="A locadora precisa conferir a disponibilidade" text={q.depositPaid ? "Seu sinal foi recebido e está registrado. A equipe vai oferecer outra opção ou devolver o valor." : "As vagas deste grupo acabaram enquanto você decidia. Nada foi cobrado. A equipe vai oferecer outra opção."} />}
        {["expired", "cancelled", "declined"].includes(q.status) && <PublicMessage title={q.status === "expired" ? "Esta proposta venceu" : "Esta cotação foi encerrada"} text="Preço e disponibilidade mudam. Faça uma nova cotação para conferir os valores de hoje."><Button asChild className="mt-4"><Link href={`/l/${q.org.slug}/cotar`}>Nova cotação</Link></Button></PublicMessage>}

        {q.price && <section aria-label="Proposta" className={q.status === "sent" ? "" : "mt-8"}>
          <h1 className="font-display text-2xl font-semibold text-balance">{q.status === "sent" ? `${q.customerName}, sua proposta: ${q.group}` : q.group}</h1>
          <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2"><div><dt className="text-muted">Retirada</dt><dd className="mt-0.5 font-medium">{at(q.startAt)}</dd></div><div><dt className="text-muted">Devolução</dt><dd className="mt-0.5 font-medium">{at(q.endAt)}</dd></div>{q.unit && <div className="sm:col-span-2"><dt className="text-muted">Local</dt><dd className="mt-0.5 font-medium">{[q.unit.name, q.unit.address, q.unit.city].filter(Boolean).join(", ")}</dd></div>}</dl>
          <table className="mt-6 w-full text-sm tabular-nums"><caption className="sr-only">Composição do preço</caption><tbody className="divide-y divide-line">
            <tr><th scope="row" className="py-2.5 text-left font-normal">{q.price.days} {q.price.days === 1 ? "diária" : "diárias"} de {money(q.price.dailyCents)}</th><td className="text-right">{money(q.price.baseCents)}</td></tr>
            {q.price.extras.map((x) => <tr key={x.id}><th scope="row" className="py-2.5 text-left font-normal">{x.name}</th><td className="text-right">{money(x.total)}</td></tr>)}
            <tr className="text-base"><th scope="row" className="py-3 text-left font-semibold">Total</th><td className="text-right text-xl font-bold">{money(q.price.totalCents)}</td></tr>
            {q.depositCents > 0 && <tr><th scope="row" className="py-2.5 text-left font-normal">Sinal para reservar (parte do total)</th><td className="text-right">{money(q.depositCents)}</td></tr>}
          </tbody></table>
          <p className="mt-2 text-sm text-muted">{q.price.kmPerDay ? `Inclui ${q.price.kmPerDay} km por dia${q.price.extraKmCents ? `; km adicional: ${money(q.price.extraKmCents)}` : ""}.` : "Consulte a franquia de quilometragem com a locadora."} O valor não inclui caução, multas nem danos.</p>
        </section>}

        {q.status === "sent" && <form onSubmit={accept} className="mt-8 space-y-4 rounded-2xl border border-line bg-panel p-5 sm:p-6">
          <h2 className="font-display text-lg font-semibold">Aceitar a proposta</h2>
          <p className="text-sm text-muted">Válida até {at(q.expiresAt!)}.</p>
          <div className="grid gap-4 sm:grid-cols-2"><Field label="Nome completo" htmlFor="a-name" required><Input id="a-name" className="h-11" required minLength={5} autoComplete="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field><Field label="CPF ou CNPJ" htmlFor="a-doc" required><Input id="a-doc" className="h-11" required autoCapitalize="characters" autoComplete="off" value={form.document} onChange={(e) => setForm({ ...form, document: maskCpfCnpj(e.target.value) })} /></Field></div>
          <Checkbox label="Conferi datas, valores e condições e quero reservar" required checked={form.accepted} onChange={(e) => setForm({ ...form, accepted: e.target.checked })} />
          {error && <PublicError>{error}</PublicError>}
          <Button type="submit" size="lg" className="w-full sm:w-auto" disabled={busy || !form.accepted}>{busy ? "Conferindo a vaga…" : "Aceitar e reter a vaga"}</Button>
        </form>}
      </>}
    </PublicShell>
  );
}

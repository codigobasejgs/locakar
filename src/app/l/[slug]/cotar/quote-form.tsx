"use client";

import { hasPhoto } from "@/lib/vehicle-image";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { zoned } from "@/components/modules/use-units";
import { PublicError } from "@/components/public/shell";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form";
import { addDays, cn, formatCurrency, maskPhone, onlyDigits, todaySP } from "@/lib/utils";

export interface QuoteOptions {
  groups: { id: string; name: string; description: string | null; image: string | null; fromCents: number | null }[];
  units: { id: string; name: string; city: string | null; state: string | null; hours: Record<string, [string, string]>; timezone: string }[];
  extras: { id: string; name: string; kind: string; charge: string; description: string | null; cents: number | null }[];
}
const DAYS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const money = (c: number) => formatCurrency(c / 100);

/** Um formulário, três decisões: quando, qual carro, quem pede. O total aparece na proposta, calculado no servidor. */
export function QuoteForm({ slug, options }: { slug: string; options: QuoteOptions }) {
  const router = useRouter(), today = todaySP(), alert = useRef<HTMLDivElement>(null);
  const [f, setF] = useState({ from: addDays(today, 1), fromTime: "09:00", to: addDays(today, 4), toTime: "09:00", unitId: options.units[0]?.id ?? "", returnUnitId: "", groupId: options.groups.length === 1 ? options.groups[0].id : "", name: "", phone: "", email: "", message: "" });
  const [extras, setExtras] = useState<string[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: k === "phone" ? maskPhone(e.target.value) : e.target.value }));
  useEffect(() => { if (error) alert.current?.focus(); }, [error]);
  const unit = options.units.find((u) => u.id === f.unitId), back = options.units.find((u) => u.id === (f.returnUnitId || f.unitId));
  const open = (u: typeof unit, date: string) => { if (!u || !date || !Object.keys(u.hours).length) return undefined; const d = new Date(`${date}T12:00:00Z`).getUTCDay(), h = u.hours[d]; return h ? `Aberta das ${h[0]} às ${h[1]}` : `Fechada ${d === 0 || d === 6 ? "no" : "na"} ${DAYS[d]}`; };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setError("");
    if (!f.groupId) return setError("Escolha um grupo de veículo.");
    if (onlyDigits(f.phone).length < 10) return setError("Informe o telefone com DDD.");
    const startAt = zoned(`${f.from}T${f.fromTime}`, unit?.timezone ?? "America/Sao_Paulo"), endAt = zoned(`${f.to}T${f.toTime}`, back?.timezone ?? "America/Sao_Paulo");
    if (endAt <= startAt) return setError("A devolução precisa ser depois da retirada.");
    setBusy(true);
    try {
      const res = await fetch("/api/public/quote", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug, name: f.name, phone: f.phone, email: f.email, groupId: f.groupId, unitId: f.unitId || null, returnUnitId: f.returnUnitId || null, startAt, endAt, extras, message: f.message }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error ?? "Não foi possível enviar. Tente de novo.");
      router.push(`/cotacao/${j.token}`);
    } catch (x) { setError(navigator.onLine ? (x as Error).message : "Você está sem internet. Seus dados continuam aqui: tente de novo quando voltar."); setBusy(false); }
  };

  return (
    <form onSubmit={submit} className="space-y-10">
      <h1 className="font-display text-2xl font-semibold text-balance sm:text-3xl">Quando você precisa do carro?</h1>
      <section aria-label="Período" className="-mt-5 grid gap-4 sm:grid-cols-2">
        {options.units.length > 0 && <>
          <Field label="Retirar em" htmlFor="q-unit" hint={open(unit, f.from)}><Select id="q-unit" className="h-11" value={f.unitId} onChange={set("unitId")} options={options.units.map((u) => ({ value: u.id, label: [u.name, u.city].filter(Boolean).join(" · ") }))} /></Field>
          <Field label="Devolver em" htmlFor="q-back" hint={open(back, f.to)}><Select id="q-back" className="h-11" value={f.returnUnitId} onChange={set("returnUnitId")} placeholder="No mesmo lugar" options={options.units.filter((u) => u.id !== f.unitId).map((u) => ({ value: u.id, label: [u.name, u.city].filter(Boolean).join(" · ") }))} /></Field>
        </>}
        <div className="grid grid-cols-[1fr_7rem] gap-2"><Field label="Retirada" htmlFor="q-from" required><Input id="q-from" className="h-11" type="date" min={today} required value={f.from} onChange={set("from")} /></Field><Field label="Hora" htmlFor="q-from-t" required><Input id="q-from-t" className="h-11" type="time" step={900} required value={f.fromTime} onChange={set("fromTime")} /></Field></div>
        <div className="grid grid-cols-[1fr_7rem] gap-2"><Field label="Devolução" htmlFor="q-to" required><Input id="q-to" className="h-11" type="date" min={f.from || today} required value={f.to} onChange={set("to")} /></Field><Field label="Hora" htmlFor="q-to-t" required><Input id="q-to-t" className="h-11" type="time" step={900} required value={f.toTime} onChange={set("toTime")} /></Field></div>
      </section>

      <fieldset>
        <legend className="font-display text-xl font-semibold">Escolha o grupo</legend>
        <p className="mt-1 text-sm text-muted">Você reserva o grupo. O modelo é confirmado na entrega.</p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {options.groups.map((g) => (
            <label key={g.id} className={cn("flex cursor-pointer gap-3 rounded-2xl border p-3 transition-colors focus-within:ring-2 focus-within:ring-brand-soft", f.groupId === g.id ? "border-brand-soft bg-white/[0.06]" : "border-line hover:border-line-strong")}>
              <input type="radio" name="group" value={g.id} checked={f.groupId === g.id} onChange={set("groupId")} className="mt-1 size-4 shrink-0 accent-[var(--theme-brand)]" />
              <span className="min-w-0 flex-1"><span className="block font-semibold">{g.name}</span>{g.description && <span className="block text-sm text-muted">{g.description}</span>}<span className="mt-1 block text-sm tabular-nums">{g.fromCents == null ? "Preço sob consulta" : <>a partir de <strong>{money(g.fromCents)}</strong> por dia</>}</span></span>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {hasPhoto(g.image) && <img src={g.image} alt="" loading="lazy" className="h-16 w-24 shrink-0 self-center rounded-lg object-cover" />}
            </label>
          ))}
        </div>
      </fieldset>

      {options.extras.length > 0 && <fieldset><legend className="font-display text-xl font-semibold">Adicionais</legend><div className="mt-3 divide-y divide-line">{options.extras.map((x) => <div key={x.id} className="flex items-start justify-between gap-4 py-3"><div><Checkbox label={x.name} checked={extras.includes(x.id)} onChange={(e) => setExtras(e.target.checked ? [...extras, x.id] : extras.filter((i) => i !== x.id))} />{x.description && <p className="ml-6 text-sm text-muted">{x.description}</p>}</div>{x.cents != null && <span className="shrink-0 text-sm tabular-nums">{money(x.cents)}{x.charge === "per_day" ? " por dia" : ""}</span>}</div>)}</div></fieldset>}

      <section aria-labelledby="q-who">
        <h2 id="q-who" className="font-display text-xl font-semibold">Seus dados</h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <Field label="Nome completo" htmlFor="q-name" required><Input id="q-name" className="h-11" required minLength={3} maxLength={120} autoComplete="name" value={f.name} onChange={set("name")} /></Field>
          <Field label="Telefone com DDD" htmlFor="q-phone" required><Input id="q-phone" className="h-11" type="tel" inputMode="tel" required autoComplete="tel-national" value={f.phone} onChange={set("phone")} /></Field>
          <Field label="E-mail" htmlFor="q-email"><Input id="q-email" className="h-11" type="email" autoComplete="email" value={f.email} onChange={set("email")} /></Field>
          <Field label="Observação" htmlFor="q-msg" className="sm:col-span-2"><Textarea id="q-msg" maxLength={1000} value={f.message} onChange={set("message")} /></Field>
        </div>
        <p className="mt-3 text-xs text-muted">Usamos seus dados só para responder a esta cotação.</p>
      </section>

      <div className="space-y-3">
        <div ref={alert} tabIndex={-1} className="outline-none">{error && <PublicError>{error}</PublicError>}</div>
        <Button type="submit" size="lg" className="w-full sm:w-auto" disabled={busy}>{busy ? "Calculando…" : "Ver minha cotação"}</Button>
        <p className="text-sm text-muted">Pedir a cotação não reserva o carro. A vaga é retida quando você aceita a proposta.</p>
      </div>
    </form>
  );
}

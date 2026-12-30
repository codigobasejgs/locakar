"use client";

import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/form";
import type { PriceResolution, SubscriptionTerms } from "@/lib/platform-billing";
import { brl } from "@/lib/plans";

interface Row { id: string; name: string; status: string; planId: string | null; terms: (SubscriptionTerms & { source: string }) | null; next: PriceResolution | null; duplicates: number; needsDecision: boolean }
type Run = (body: Record<string, unknown>, ok: string) => Promise<boolean>;
const SOURCE: Record<string, string> = { checkout: "aceite na fatura", backfill: "derivado das faturas pagas", decision: "decisão registrada" };

/** Preço contratado de cada locadora. Casos sem condição clara ficam aqui: ninguém é reajustado nem suspenso por dúvida. */
export function PriceReview({ run }: { run: Run }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(
    () => fetch("/api/platform/admin?view=price_review", { cache: "no-store" }).then(async (r) => {
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "Não foi possível carregar os preços contratados.");
      setRows(j.rows);
      setError("");
    }).catch((e: Error) => setError(e.message)),
    [],
  );
  useEffect(() => { load(); }, [load]);
  const pending = rows?.filter((r) => r.needsDecision) ?? [];
  return (
    <section className="rounded-2xl border border-line bg-surface p-5" aria-labelledby="price-review">
      <h2 id="price-review" className="text-sm font-semibold">Preço contratado ({pending.length} para decidir)</h2>
      <p className="mt-1 text-xs text-muted">Quem está em revisão não recebe cobrança com valor maior nem é suspenso até a decisão.</p>
      {error && <p role="alert" className="mt-3 text-sm text-red-300">{error} <button type="button" className="underline" onClick={load}>Tentar de novo</button></p>}
      {!rows && !error && <p role="status" className="mt-3 text-sm text-muted">Carregando…</p>}
      <ul className="mt-3 divide-y divide-line">
        {[...pending, ...(rows ?? []).filter((r) => !r.needsDecision)].map((r) => (
          <li key={r.id} className="space-y-2 py-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 truncate font-medium">{r.name}</span>
              <span className="flex items-center gap-2 tabular-nums">
                {r.duplicates > 0 && <Badge tone="danger">{r.duplicates} pagamento(s) em duplicidade</Badge>}
                {r.needsDecision ? <Badge tone="warning">Em revisão</Badge> : r.next?.status === "ok" ? <span>{brl(r.next.cents)} a cada 30 dias</span> : <span className="text-muted">Sem plano cobrável</span>}
              </span>
            </div>
            <p className="text-xs text-muted">
              {r.terms ? `Contratou ${brl(r.terms.price_cents)} em ${new Date(r.terms.accepted_at).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })} (${SOURCE[r.terms.source] ?? r.terms.source}). ` : "Sem aceite registrado. "}
              {r.next?.text}
            </p>
            {r.needsDecision && r.planId && <Decision row={r} run={async (b, ok) => { const done = await run(b, ok); if (done) await load(); return done; }} />}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Decision({ row, run }: { row: Row; run: Run }) {
  const [price, setPrice] = useState(row.terms ? (row.terms.price_cents / 100).toFixed(2).replace(".", ",") : "");
  const [guarantee, setGuarantee] = useState("while_active");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const cents = Math.round(Number(price.replace(/\./g, "").replace(",", ".")) * 100);
  const id = (k: string) => `terms-${row.id}-${k}`;
  return (
    <form
      className="grid gap-3 rounded-xl border border-line p-3 sm:grid-cols-2"
      onSubmit={async (e) => { e.preventDefault(); setBusy(true); await run({ action: "decide_terms", organizationId: row.id, planId: row.planId, priceCents: cents, guarantee, reason }, "Condição registrada."); setBusy(false); }}
    >
      <Field label="Preço do ciclo de 30 dias (R$)" htmlFor={id("price")} required><Input id={id("price")} inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} required /></Field>
      <Field label="Continuidade" htmlFor={id("guarantee")}><Select id={id("guarantee")} value={guarantee} onChange={(e) => setGuarantee(e.target.value)} options={[{ value: "while_active", label: "Manter enquanto ativa" }, { value: "none", label: "Seguir a tabela nas próximas" }]} /></Field>
      <Field label="Motivo e evidência" htmlFor={id("reason")} required className="sm:col-span-2" hint="Fica na auditoria. Faturas anteriores não mudam."><Input id={id("reason")} value={reason} minLength={10} maxLength={400} onChange={(e) => setReason(e.target.value)} required /></Field>
      <Button type="submit" size="sm" disabled={busy || !(cents >= 100) || reason.trim().length < 10}>{busy ? "Registrando…" : "Registrar condição"}</Button>
    </form>
  );
}

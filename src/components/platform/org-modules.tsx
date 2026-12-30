"use client";

import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { MODULES, MODULE_GROUPS, moduleOf, type ModuleKey } from "@/lib/modules";

/** Libera ou desliga recursos novos por locadora. Desligar esconde a tela e bloqueia gravação; os dados ficam. */
export function OrgModules({ orgId, act }: { orgId: string; act: (body: Record<string, unknown>, ok: string) => Promise<boolean> }) {
  const [on, setOn] = useState<Set<string> | null>(null), [error, setError] = useState(""), [target, setTarget] = useState<ModuleKey | null>(null), [reason, setReason] = useState(""), [busy, setBusy] = useState(false);
  const load = useCallback(() => fetch(`/api/platform/admin?view=modules&org=${orgId}`, { cache: "no-store" }).then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || "Não foi possível carregar os recursos."); setOn(new Set(j.modules)); setError(""); }).catch((e: Error) => setError(e.message)), [orgId]);
  useEffect(() => { load(); }, [load]);
  const t = target && moduleOf(target), turningOn = Boolean(target && !on?.has(target));
  return (
    <div>
      <p className="mb-3 text-xs text-muted">Tudo começa desligado. Ligue um por vez, com a locadora avisada. Desligar não apaga dados.</p>
      {error && <p role="alert" className="text-sm text-red-300">{error} <button type="button" className="underline" onClick={load}>Tentar de novo</button></p>}
      {!on && !error && <p role="status" className="text-sm text-muted">Carregando…</p>}
      {on && MODULE_GROUPS.map((g) => (
        <div key={g} className="mt-3"><h4 className="text-xs font-semibold text-muted">{g}</h4>
          <ul className="divide-y divide-line">{MODULES.filter((m) => m.group === g).map((m) => (
            <li key={m.key} className="py-2.5 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2"><span className="min-w-0 flex-1 basis-56"><span className="font-medium">{m.label}</span><span className="block text-xs text-muted">{m.description}{m.works && ` Funciona melhor com: ${m.works.map((w) => moduleOf(w).label).join(", ")}.`}</span>{m.external && <span className="block text-xs text-amber-300">{m.external}</span>}</span><span className="flex items-center gap-2"><Badge tone={on.has(m.key) ? "success" : "neutral"}>{on.has(m.key) ? "Ligado" : "Desligado"}</Badge><Button size="sm" variant={on.has(m.key) ? "ghost" : "outline"} aria-expanded={target === m.key} aria-label={`${on.has(m.key) ? "Desligar" : "Ligar"} ${m.label}`} onClick={() => { setTarget(target === m.key ? null : m.key); setReason(""); }}>{on.has(m.key) ? "Desligar" : "Ligar"}</Button></span></div>
              {target === m.key && t && <form className="mt-2 flex flex-wrap items-end gap-2 rounded-xl border border-line p-3" onSubmit={async (e) => { e.preventDefault(); setBusy(true); const done = await act({ action: "module", module: m.key, enabled: turningOn, reason }, turningOn ? `${m.label}: ligado.` : `${m.label}: desligado. Os dados foram mantidos.`); if (done) { setTarget(null); await load(); } setBusy(false); }}>
                <Field label={turningOn ? "Motivo para ligar" : "Motivo para desligar"} htmlFor={`mod-${m.key}`} required className="min-w-56 flex-1"><Input id={`mod-${m.key}`} value={reason} required minLength={5} maxLength={300} autoFocus onChange={(e) => setReason(e.target.value)} /></Field><Button type="submit" disabled={busy} variant={turningOn ? "primary" : "danger"}>{turningOn ? "Ligar" : "Desligar"}</Button>
              </form>}
            </li>))}</ul></div>
      ))}
    </div>
  );
}

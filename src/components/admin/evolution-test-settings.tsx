"use client";

import { FlaskConical, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form";
import { maskPhone } from "@/lib/utils";

/**
 * Teste de botões/listas nativos da Evolution só nas conversas escolhidas.
 * Desligado = todas as conversas seguem com o menu numerado de sempre.
 */
export function EvolutionTestSettings() {
  const [state, setState] = useState<{ enabled: boolean; phones: string[]; migrationReady: boolean } | null>(null);
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch("/api/whatsapp/evolution-test", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => alive && j && setState(j))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const save = async (enabled: boolean, phones: string[]) => {
    setBusy(true);
    try {
      const res = await fetch("/api/whatsapp/evolution-test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled, phones }) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error ?? "Não foi possível salvar.");
      setState((s) => ({ migrationReady: s?.migrationReady ?? true, enabled: j.enabled, phones: j.phones }));
      toast.success(enabled ? "Teste ligado para os números informados." : "Teste desligado: todas as conversas voltaram ao menu numerado.");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!state) return null;
  const phones = state.phones;
  const add = () => {
    const d = phone.replace(/\D/g, "");
    if (d.length < 10) return void toast.error("Informe o celular com DDD.");
    setPhone("");
    void save(state.enabled, [...phones, d]);
  };

  return (
    <div className="space-y-3 rounded-xl border border-line p-4 text-sm sm:col-span-2" data-tour="evolution-test">
      <div className="flex flex-wrap items-center gap-2">
        <FlaskConical className="size-4 text-brand-soft" aria-hidden />
        <p className="font-medium">Botões e listas no WhatsApp (teste)</p>
        <Badge tone={state.enabled ? "success" : "neutral"}>{state.enabled ? "Ligado" : "Desligado"}</Badge>
      </div>
      <p className="text-xs text-muted">
        Envia <strong>botões clicáveis</strong> (até 3 por mensagem, com “Mais opções”) nas conversas colocadas em <strong>Botões (menu)</strong> na tela Conversas. Opcionalmente, adicione números abaixo para restringir o teste só a eles.
      </p>
      {!state.migrationReady && <p className="text-xs text-amber-300">Falta aplicar a migration do teste no banco.</p>}
      <ul className="flex flex-wrap gap-2">
        {phones.map((p) => (
          <li key={p} className="flex items-center gap-1 rounded-lg border border-line px-2 py-1 font-mono text-xs">
            {maskPhone(p.replace(/^55/, ""))}
            <button type="button" className="text-muted hover:text-white" aria-label={`Remover ${p}`} disabled={busy} onClick={() => save(state.enabled, phones.filter((x) => x !== p))}>
              ×
            </button>
          </li>
        ))}
        {!phones.length && <li className="text-xs text-muted">Sem filtro de número: vale para as conversas em modo Botões.</li>}
      </ul>
      <div className="flex flex-wrap items-end gap-2">
        <Input aria-label="Celular de teste" placeholder="(11) 99999-9999" inputMode="tel" value={phone} onChange={(e) => setPhone(maskPhone(e.target.value))} className="h-9 max-w-48" />
        <Button size="sm" variant="outline" disabled={busy || phones.length >= 10} onClick={add}>
          Restringir a número
        </Button>
        {state.enabled ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => save(false, phones)}>
            {busy ? <Loader2 className="animate-spin" /> : null} Desligar botões
          </Button>
        ) : (
          <Button size="sm" disabled={busy} onClick={() => save(true, phones)}>
            {busy ? <Loader2 className="animate-spin" /> : null} Ligar botões
          </Button>
        )}
      </div>
    </div>
  );
}

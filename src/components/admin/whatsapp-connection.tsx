"use client";

import { CheckCircle2, KeyRound, LogOut, QrCode, RefreshCw, Send, Smartphone } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/form";
import { useOrganization } from "@/hooks/use-organization";
import { COMPANY } from "@/lib/company";
import { isSupabaseEnabled } from "@/lib/supabase/env";
import { maskPhone } from "@/lib/utils";

interface Status {
  configured?: boolean;
  connected?: boolean;
  number?: string;
  profileName?: string;
  qr?: string;
  pairingCode?: string;
  error?: string;
}

const pretty = (n?: string) => (n?.startsWith("55") ? maskPhone(n.slice(2)) : n);

/**
 * Conexão do WhatsApp da LOCAKAR: mostra o QR Code e se atualiza sozinha até conectar.
 * Enquanto desconectado busca um QR novo a cada 20s (o QR expira); conectado, confere a cada 60s.
 */
export function WhatsAppConnection() {
  const { org } = useOrganization();
  const orgName = org?.branding?.displayName || org?.name || COMPANY.name;
  const defaultPhone = maskPhone((org?.whatsapp || org?.phone || COMPANY.whatsapp.e164).replace(/^55(?=\d{10,11}$)/, ""));
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [testPhone, setTestPhone] = useState(defaultPhone);

  const [pairPhone, setPairPhone] = useState(defaultPhone);
  const [pairing, setPairing] = useState<string | null>(null);

  const load = useCallback(async (forceQr = false) => {
    try {
      // Com código de pareamento na tela, só consulta o estado: pedir QR novo invalidaria o código.
      const res = await fetch(!forceQr && pairing ? "/api/whatsapp?check=1" : "/api/whatsapp", { cache: "no-store" });
      const json = (await res.json()) as Status;
      setStatus((old) => (res.ok ? { ...json, qr: json.qr ?? (json.connected ? undefined : old?.qr) } : { error: json.error ?? "Falha ao consultar o WhatsApp." }));
      if (json.connected) setPairing(null);
      else if (json.pairingCode) setPairing(json.pairingCode);
    } catch {
      setStatus({ error: "Sem conexão com o servidor." });
    }
  }, [pairing]);

  const pair = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/whatsapp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "pair", phone: pairPhone }) });
      const json = (await res.json().catch(() => ({}))) as { pairingCode?: string; qr?: string; error?: string };
      if (!res.ok || !json.pairingCode) throw new Error(json.error ?? "Não foi possível gerar o código.");
      setPairing(json.pairingCode);
      if (json.qr) setStatus((old) => (old ? { ...old, qr: json.qr } : old));
      toast.success("Código de pareamento gerado. Digite no WhatsApp em até 1 minuto.");
    } catch (e) {
      toast.error((e as Error).message);
    }
    setBusy(false);
  };

  useEffect(() => {
    if (!isSupabaseEnabled) return;
    let alive = true;
    const tick = async () => alive && (await load());
    tick();
    const id = setInterval(tick, status?.connected ? 60_000 : 20_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [load, status?.connected]);

  const act = async (action: "logout" | "restart" | "test") => {
    setBusy(true);
    try {
      const res = await fetch("/api/whatsapp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, phone: testPhone }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Falha na operação.");
      if (action === "test") toast.success(`Mensagem de teste enviada para ${testPhone}.`);
      if (action === "logout") {
        setPairing(null);
        toast.success("WhatsApp desconectado. Conecte pelo QR Code ou pelo código de pareamento.");
      }
      await load(action === "logout");
    } catch (e) {
      toast.error((e as Error).message);
    }
    setBusy(false);
  };

  if (!isSupabaseEnabled) return <p className="text-sm text-muted sm:col-span-2">Disponível com o banco de dados conectado.</p>;
  if (!status) return <div className="h-40 animate-pulse rounded-xl bg-white/[0.04] sm:col-span-2" aria-busy="true" aria-label="Carregando" />;
  if (status.error) {
    return (
      <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
        <p className="text-sm text-red-300">{status.error}</p>
        <Button variant="outline" size="sm" onClick={() => void load()}>
          <RefreshCw /> Tentar novamente
        </Button>
      </div>
    );
  }
  if (!status.configured) {
    return (
      <p className="text-sm text-amber-300 sm:col-span-2">
        Configure EVOLUTION_API_URL e EVOLUTION_API_KEY na Vercel para ativar o WhatsApp.
      </p>
    );
  }

  if (status.connected) {
    return (
      <>
        <div className="flex items-center gap-3 sm:col-span-2">
          <CheckCircle2 className="size-8 text-emerald-300" aria-hidden />
          <div>
            <p className="flex items-center gap-2 font-medium">
              Conectado <Badge tone="success">Ativo</Badge>
            </p>
            <p className="text-sm text-muted">
              {status.profileName ? `${status.profileName} · ` : ""}
              {pretty(status.number) ?? "número conectado"}
            </p>
          </div>
        </div>
        <Field label="Enviar mensagem de teste para" htmlFor="wa-test">
          <Input id="wa-test" value={testPhone} onChange={(e) => setTestPhone(maskPhone(e.target.value))} inputMode="tel" />
        </Field>
        <div className="flex flex-wrap items-end gap-2">
          <Button variant="outline" onClick={() => act("test")} disabled={busy}>
            <Send /> Enviar teste
          </Button>
          <Button variant="outline" onClick={() => setConfirmLogout(true)} disabled={busy}>
            <QrCode /> Reconectar (QR ou código)
          </Button>
          <Button variant="ghost" onClick={() => setConfirmLogout(true)} disabled={busy}>
            <LogOut /> Desconectar
          </Button>
        </div>
        <ConfirmDialog
          open={confirmLogout}
          onOpenChange={setConfirmLogout}
          title="Desconectar para gerar novo QR Code / código?"
          description="A sessão atual será encerrada e aparecerão imediatamente o QR Code e o gerador de código de pareamento por número de telefone."
          confirmLabel="Desconectar e gerar"
          onConfirm={() => act("logout")}
        />
      </>
    );
  }

  return (
    <div className="grid gap-5 sm:col-span-2 md:grid-cols-[240px_1fr]">
      <div className="space-y-2">
        <div className="grid aspect-square w-full max-w-60 place-items-center rounded-xl bg-white p-3">
          {status.qr ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={status.qr} alt={`QR Code para conectar o WhatsApp de ${orgName}`} className="size-full" />
          ) : (
            <RefreshCw className="size-8 animate-spin text-zinc-400" aria-label="Gerando QR Code" />
          )}
        </div>
        <Button variant="outline" size="sm" className="w-full max-w-60" onClick={() => { setPairing(null); void load(true); }} disabled={busy}>
          <RefreshCw /> Gerar novo QR Code
        </Button>
      </div>
      <div className="space-y-4 text-sm text-zinc-300">
        <p className="flex flex-wrap items-center gap-2 font-medium text-white">
          <Smartphone className="size-4 text-brand-soft" aria-hidden /> Conecte o WhatsApp — {orgName} <Badge tone="warning">Aguardando conexão</Badge>
        </p>
        <div className="space-y-1.5 rounded-xl border border-line bg-white/[0.02] p-3">
          <p className="flex items-center gap-1.5 font-medium text-white"><QrCode className="size-4 text-brand-soft" aria-hidden /> Opção 1 — Ler QR Code com a câmera</p>
          <ol className="list-decimal space-y-1 pl-5 text-xs text-zinc-300">
            <li>Abra o WhatsApp no celular da locadora ({defaultPhone}).</li>
            <li>Toque em <strong>⋮ (Android)</strong> ou <strong>Configurações (iPhone)</strong> → <strong>Dispositivos conectados</strong> → <strong>Conectar dispositivo</strong>.</li>
            <li>Aponte a câmera para o QR Code ao lado (renova a cada 20s enquanto nenhum código estiver aberto).</li>
          </ol>
        </div>
        <div className="space-y-2.5 rounded-xl border border-line bg-white/[0.02] p-3">
          <p className="flex items-center gap-1.5 font-medium text-white"><KeyRound className="size-4 text-brand-soft" aria-hidden /> Opção 2 — Código de pareamento por número</p>
          <p className="text-xs text-muted">Digite o número do WhatsApp com DDD para gerar o código de 8 caracteres e conectar sem câmera.</p>
          <div className="flex flex-wrap items-end gap-2">
            <Input aria-label="Celular do WhatsApp que será conectado" placeholder="(11) 99999-9999" inputMode="tel" value={pairPhone} onChange={(e) => setPairPhone(maskPhone(e.target.value))} className="h-9 max-w-48" />
            <Button size="sm" onClick={pair} disabled={busy || pairPhone.replace(/\D/g, "").length < 10}>
              <KeyRound /> {pairing ? "Gerar novo código" : "Gerar código"}
            </Button>
          </div>
          {pairing && (
            <div role="status" className="space-y-1 rounded-xl border border-brand/40 bg-brand/10 p-3">
              <p className="font-mono text-2xl font-semibold tracking-[0.3em] text-white">{pairing}</p>
              <p className="text-xs text-zinc-200">No celular: <strong>Dispositivos conectados → Conectar dispositivo → Conectar com número de telefone</strong> e digite o código acima (válido por ~1 minuto).</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

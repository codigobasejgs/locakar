"use client";

import { Ban, Copy, Eye, FilePlus2, Mail, Printer } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/form";
import { AutentiqueProcess, SendToAutentique, useContractSignature, type SignatureInfo, type SignatureState } from "@/components/admin/contract-signature";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import { sendEmailRequest } from "@/lib/api";
import { authService } from "@/lib/auth";
import { CONTRACT_STATUS, ROUTES } from "@/lib/constants";
import { missingClientFields, missingCompanyFields } from "@/lib/contract";
import { contractDocument, docIssuer } from "@/lib/documents";
import { newId } from "@/lib/utils";
import type { Contract, Rental } from "@/types";
import { useOrganization } from "@/hooks/use-organization";
import { moduleOn } from "@/lib/modules";
import { contractIssues } from "@/lib/contract-review";

const when = (iso?: string) => (iso ? new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "—");

/** Abre documento HTML em nova aba para imprimir ou salvar em PDF. */
export function openDocument(html: string) {
  const w = window.open("", "_blank");
  if (!w) return toast.error("Permita pop-ups para abrir o documento.");
  w.document.open();
  w.document.write(html);
  w.document.close();
}

export function ContractPanel({ rental }: { rental: Rental }) {
  const { data, settings, create, update, reload } = useAdminData();
  const { clientById, vehicleById } = useLookups();
  const { modules, org } = useOrganization();
  const [busy, setBusy] = useState(false);
  const [cancelling, setCancelling] = useState<Contract | null>(null);
  const [viewing, setViewing] = useState<Contract | null>(null);
  /** Campos do modelo que não existem no sistema: a pessoa escreve antes de emitir. */
  const [asking, setAsking] = useState<{ id: string; label: string }[] | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const client = clientById.get(rental.clientId);
  const vehicle = vehicleById.get(rental.vehicleId);

  const contracts = (data!.contracts ?? [])
    .filter((c) => c.rentalId === rental.id)
    .sort((a, b) => (b.issuedAt ?? "").localeCompare(a.issuedAt ?? ""));
  const active = contracts.find((c) => c.status !== "cancelled");
  const { info: signature, setInfo: setSignature, reload: reloadSignature } = useContractSignature(active?.id);
  const process = signature?.state?.process;
  // Envio ativo na Autentique substitui o link próprio até concluir, recusar ou ser cancelado.
  const external = !!process && ["sending", "awaiting_signature", "partially_signed"].includes(process.status);
  const onSignature = (state: SignatureState | null) => {
    setSignature((cur) => (cur ? { ...cur, state } : cur));
    if (active && state?.process.status === "completed") void reload("contracts", active.id);
  };

  const signUrl = (c: Contract) => `${window.location.origin}/assinar/${c.token}`;

  const issue = async (manualValues?: Record<string, string>) => {
    if (!client || !vehicle) return;
    const missingCompany = missingCompanyFields(settings.company);
    if (missingCompany.length) return void toast.error(`Complete os dados da empresa em Configurações: ${missingCompany.join(", ")}.`);
    const missingClient = missingClientFields(client);
    if (missingClient.length) return void toast.error(`Complete o cadastro do cliente: ${missingClient.join(", ")}.`);
    setBusy(true);

    try {
      // 1. Resolve o contrato pelo motor determinístico
      const resolveRes = await fetch("/api/contracts/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rentalId: rental.id, manualValues }),
      });
      const resolved = await resolveRes.json();
      if (!resolveRes.ok) throw new Error(resolved.error || "Falha ao resolver contrato.");

      const missing = ((resolved.missingRequired ?? []) as string[]).filter((x) => !x.startsWith("Campo adicional: "));
      if (missing.length) return void toast.error(`Dados obrigatórios pendentes: ${missing.join(", ")}. Atualize antes de emitir.`);
      if (resolved.missingManual?.length) return void setAsking(resolved.missingManual);
      setAsking(null);
      setAnswers({});

      if (moduleOn(modules, "clause_review")) {
        const stop = contractIssues(resolved.content, rental, client, undefined, settings.company.signerName ? 2 : 1).filter((i) => i.blocking);
        if (stop.length) return void toast.error(`Contrato não emitido. ${stop.map((i) => i.text).join(" ")} ${stop[0].fix}`, { duration: 15000 });
      }

      const staff = await authService.getSession();
      const contract: Contract = {
        id: newId(),
        rentalId: rental.id,
        status: "pending",
        token: Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join(""),
        content: resolved.content,
        clientName: client.name,
        clientCpf: client.cpf,
        clientEmail: client.email,
        companySigner: settings.company.signerName,
        companySignature: settings.company.signerSignature,
        companyEmail: settings.company.email || staff?.email,
        ...(resolved.hasTemplate && { templateId: resolved.templateId, templateVersion: resolved.templateVersion, resolvedSnapshot: resolved.snapshot }),
      };

      if (!(await create("contracts", contract))) return;
      const origin = resolved.hasTemplate ? `modelo "${resolved.templateName}" (v${resolved.templateVersion})` : "modelo padrão";
      // Autentique ativa: o contrato já sai para assinatura lá. O link próprio fica só como alternativa.
      const url = `/api/contracts/${contract.id}/signature`;
      const cfg = (await fetch(url, { cache: "no-store" }).then((r) => r.json(), () => null)) as SignatureInfo | null;
      if (!cfg?.enabled) return void toast.success(`Contrato gerado com o ${origin}.`);
      try {
        const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "send" }), cache: "no-store" });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error ?? "Falha ao enviar para a Autentique.");
        setSignature({ enabled: true, environment: cfg.environment, state: json.state });
        toast.success(`Contrato gerado com o ${origin} e enviado para assinatura na Autentique.`);
      } catch (e) {
        toast.error(`Contrato gerado, mas o envio à Autentique falhou: ${(e as Error).message} Use "Enviar para assinatura".`);
      }
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const send = async (c: Contract) => {
    setBusy(true);
    try {
      const to = await sendEmailRequest({ kind: "contract_signature", contractId: c.id });
      if (signature?.enabled) {
        await reloadSignature();
        toast.success("Pedido de assinatura enviado pela Autentique.");
      } else toast.success(`Link de assinatura enviado para ${to}.`);
    } catch (e) {
      toast.error((e as Error).message);
    }
    setBusy(false);
  };

  const copy = async (c: Contract) => {
    try {
      await navigator.clipboard.writeText(signUrl(c));
      toast.success("Link de assinatura copiado.");
    } catch {
      toast.error("Não foi possível copiar. Abra o contrato e copie o link manualmente.");
    }
  };

  return (
    <Card>
      <CardHeader
        title="Contrato e assinatura"
        description={active ? `Emitido em ${when(active.issuedAt)}` : "Gere o contrato para assinatura eletrônica do cliente."}
        action={active && <StatusBadge map={CONTRACT_STATUS} value={active.status} />}
      />
      <div className="space-y-4 p-5">
        {!active && (
          <>
            <Button onClick={() => issue()} disabled={busy}>
              <FilePlus2 /> Gerar contrato
            </Button>
            {missingCompanyFields(settings.company).length > 0 && (
              <p className="text-xs text-amber-300">
                Antes, preencha os dados da empresa em{" "}
                <Link href={ROUTES.settings} className="underline">
                  Configurações
                </Link>
                .
              </p>
            )}
          </>
        )}

        {active && signature?.state && <AutentiqueProcess contractId={active.id} state={signature.state} onChange={onSignature} />}

        {active?.status === "pending" && !external && (
          <>
            {signature?.enabled && client && (
              <div className="flex flex-wrap items-center gap-2">
                <SendToAutentique contract={active} client={client} environment={signature.environment} onSent={onSignature} />
                <span className="text-xs text-muted">Recomendado: assinatura eletrônica pela Autentique.</span>
              </div>
            )}
            {!signature?.enabled && (
              <p className="text-sm text-zinc-300">
                O cliente assina pelo link com CPF, selfie e assinatura.{" "}
                O link vai por e-mail{client?.email ? <> (<strong>{client.email}</strong>)</> : " (cliente sem e-mail)"} e WhatsApp ({client?.phone ?? "sem telefone"}).
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              {/* Com Autentique ativa, o link próprio some: o cliente só assina pela Autentique. */}
              {!signature?.enabled && (
                <>
                  <Button onClick={() => send(active)} disabled={busy}>
                    <Mail /> Enviar ao cliente
                  </Button>
                  <Button variant="outline" onClick={() => copy(active)}>
                    <Copy /> Copiar link
                  </Button>
                  <Button variant="outline" asChild>
                    <a href={`/assinar/${active.token}`} target="_blank" rel="noopener noreferrer">
                      <Eye /> Assinar presencialmente
                    </a>
                  </Button>
                </>
              )}
              <Button variant="ghost" onClick={() => setCancelling(active)}>
                <Ban /> Cancelar
              </Button>
            </div>
          </>
        )}

        {active?.status === "signed" && (
          <div className="flex items-center gap-4">
            {active.selfie && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={active.selfie} alt={`Selfie de ${active.signedName}`} className="size-20 shrink-0 rounded-xl object-cover ring-1 ring-line" />
            )}
            <p className="text-sm text-zinc-300">
              Assinado por <strong>{active.signedName}</strong> em {when(active.signedAt)} · IP {active.signedIp ?? "—"}
              <span className="block text-xs text-muted">Confira se a selfie corresponde ao documento do cliente.</span>
            </p>
          </div>
        )}

        {contracts.length > 0 && (
          <ul className="divide-y divide-line rounded-xl border border-line">
            {contracts.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 text-sm">
                <span>
                  <StatusBadge map={CONTRACT_STATUS} value={c.status} />
                  <span className="ml-2 text-xs text-muted">emitido {when(c.issuedAt)}</span>
                </span>
                <span className="flex gap-1">
                  <Button variant="ghost" size="sm" onClick={() => setViewing(c)}>
                    <Eye /> Ver
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => openDocument(contractDocument(c, docIssuer(org), { withSelfie: true }))}>
                    <Printer /> Imprimir
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <Dialog open={!!viewing} onOpenChange={(o) => !o && setViewing(null)} title="Contrato" size="lg">
        {viewing && (
          <>
            <pre className="max-h-[60vh] overflow-y-auto whitespace-pre-wrap rounded-xl bg-white p-4 font-sans text-sm text-zinc-900">{viewing.content}</pre>
            <p className="mt-2 break-all text-xs text-muted">SHA-256: {viewing.contentHash ?? "—"}</p>
          </>
        )}
      </Dialog>

      <Dialog open={!!asking} onOpenChange={(o) => !o && !busy && setAsking(null)} title="Complete o contrato" description="O modelo da locadora tem campos que não estão no cadastro. Escreva o que deve sair em cada um." size="md">
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); void issue(Object.fromEntries((asking ?? []).map((f) => [f.id, (answers[f.id] ?? "").trim()]))); }}>
          {asking?.map((f) => (
            <Field key={f.id} label={f.label} htmlFor={`manual-${f.id}`} required>
              <Input id={`manual-${f.id}`} required maxLength={300} value={answers[f.id] ?? ""} onChange={(e) => setAnswers({ ...answers, [f.id]: e.target.value })} />
            </Field>
          ))}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => setAsking(null)}>Cancelar</Button>
            <Button type="submit" disabled={busy}>Gerar contrato</Button>
          </div>
        </form>
      </Dialog>

      <ConfirmDialog
        open={!!cancelling}
        onOpenChange={(o) => !o && setCancelling(null)}
        title="Cancelar contrato?"
        description="O link de assinatura deixa de funcionar. Você poderá gerar um novo contrato em seguida."
        confirmLabel="Cancelar contrato"
        onConfirm={async () => {
          if (cancelling && (await update("contracts", cancelling.id, { status: "cancelled" }))) toast.success("Contrato cancelado.");
        }}
      />
    </Card>
  );
}

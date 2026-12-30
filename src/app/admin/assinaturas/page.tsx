"use client";

import { ExternalLink, FileDown, PenLine, Upload } from "lucide-react";
import { toast } from "sonner";
import { ItemList, ModulePage, Section, State, fileSha256, rows, rpc, useAction, useModule, useModuleQuery, when } from "@/components/modules/kit";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import type { Tone } from "@/lib/constants";
import { orgPath } from "@/lib/org-path";
import { contractIssues } from "@/lib/contract-review";
import { getSupabase } from "@/lib/supabase/client";
import { isSupabaseEnabled } from "@/lib/supabase/env";

interface External { id: string; contract_id: string; document_code: string; version: number; status: string; original_path: string; signed_path: string | null; original_sha256: string; signed_sha256: string | null; expected_signers: { id: string; name: string }[]; checks: { at: string; result: string; reference: string; status: string; missing: { name: string }[]; note?: string }[]; completed_at: string | null; created_at: string }
const STATUS: Record<string, [string, Tone]> = { waiting: ["Aguardando o PDF assinado", "warning"], checking: ["Conferir no VALIDAR", "info"], partial: ["Falta assinatura", "warning"], inconclusive: ["Resultado inconclusivo", "warning"], rejected: ["Recusada na conferência", "danger"], completed: ["Concluída", "success"], cancelled: ["Cancelada", "neutral"] };
const PORTAL = "https://assinador.iti.br", VALIDAR = "https://validar.iti.gov.br";
export default function ExternalSignaturesPage() {
  const { data, refresh } = useAdminData();
  const { clientById } = useLookups();
  const { allowed } = useModule("external_signature"), review = useModule("clause_review");
  const k0 = data!.contracts[0];
  const query = useModuleQuery<External[]>((db) => rows(db.from("external_signatures").select("*").order("created_at", { ascending: false })), k0 ? [{ id: "e", contract_id: k0.id, document_code: "FE-EXEMPLO-V1-A1B2C3", version: 1, status: "checking", original_path: "", signed_path: "x", original_sha256: "a", signed_sha256: "b", expected_signers: [{ id: "client", name: k0.clientName }, { id: "company", name: "Locadora" }], checks: [], completed_at: null, created_at: new Date().toISOString() }] : []);
  const action = useAction(() => { query.reload(); void refresh("contracts"); });
  const list = query.data ?? [], active = new Set(list.filter((e) => ["waiting", "checking", "partial", "inconclusive"].includes(e.status)).map((e) => e.contract_id)), pending = data!.contracts.filter((k) => k.status === "pending" && !active.has(k.id));
  const open = async (path: string | null) => { if (!path || !isSupabaseEnabled) return void toast.info("Demonstração: sem arquivo."); const { data: s } = await getSupabase().storage.from("documentos").createSignedUrl(path, 600, { download: true }); if (s?.signedUrl) window.open(s.signedUrl, "_blank", "noopener,noreferrer"); else toast.error("Arquivo não encontrado."); };
  const start = () => action.open({
    title: "Assinar pelo GOV.BR", submit: "Gerar PDF", success: "PDF gerado com código e versão. Baixe e envie aos signatários.", description: "O contrato fica reservado para este fluxo. Assinatura própria e Autentique ficam bloqueadas até concluir ou cancelar.", fields: [{ name: "contract", label: "Contrato pendente", type: "select", required: true, wide: true, options: pending.map((k) => ({ value: k.id, label: `${k.clientName} · ${k.issuedAt ? when(k.issuedAt) : "sem data"}` })) }],
    run: async (v) => {
      if (!isSupabaseEnabled) throw new Error("Demonstração: esta ação não gera arquivo.");
      const k = data!.contracts.find((x) => x.id === v.contract)!, r = data!.rentals.find((x) => x.id === k.rentalId), stop = review.on && r ? contractIssues(k.content, r, clientById.get(r.clientId)).filter((i) => i.blocking) : [];
      if (stop.length) throw new Error(`${stop[0].text} ${stop[0].fix}`);
      const res = await fetch(`/api/contracts/${v.contract}/external`, { method: "POST" }), j = await res.json().catch(() => ({})); if (!res.ok) throw new Error(j.error ?? "Não foi possível gerar o PDF.");
    },
  });
  const upload = (e: External) => action.open({
    title: "Enviar PDF assinado", submit: "Enviar para conferência", success: "Arquivo recebido. Falta conferir no VALIDAR.", description: "Envie o arquivo baixado do portal. PDF impresso ou fotografado perde a assinatura. Enviar não conclui nada.", fields: [{ name: "file", label: "PDF assinado", type: "file", accept: "application/pdf", required: true }],
    run: async (_v, files) => { const f = files.file!; if (f.type !== "application/pdf") throw new Error("Envie o arquivo em PDF."); const sha = await fileSha256(f); if (sha === e.original_sha256) throw new Error("Este é o arquivo original, sem assinatura."); const path = await orgPath(`contracts/${e.contract_id}/externa/${e.document_code}-assinado-${sha.slice(0, 10)}.pdf`), { error } = await getSupabase().storage.from("documentos").upload(path, f, { upsert: false, contentType: "application/pdf" }); if (error && !/exists|duplicate/i.test(error.message)) throw new Error("O arquivo não chegou. Tente de novo."); await rpc("upload_external_signature", { p_id: e.id, p_path: path, p_sha: sha }); },
  });
  const check = (e: External) => action.open({
    title: "Registrar conferência", size: "lg", submit: "Registrar resultado", success: "Conferência registrada.", initial: { signers: "" },
    description: <>Abra o arquivo assinado em <a className="underline" href={VALIDAR} target="_blank" rel="noopener noreferrer">validar.iti.gov.br</a> e copie o que apareceu. Código esperado: <strong>{e.document_code}</strong>.</>,
    fields: [{ name: "result", label: "Resultado no VALIDAR", type: "select", required: true, options: [{ value: "valid", label: "Assinatura aprovada" }, { value: "invalid", label: "Reprovada" }, { value: "inconclusive", label: "Indeterminada ou indisponível" }] }, { name: "code", label: "Código impresso no rodapé do PDF", required: true }, { name: "signers", label: "Quem aparece como signatário", type: "checks", options: e.expected_signers.map((s) => ({ value: s.id, label: s.name })) }, { name: "match", label: "Li o PDF: é o mesmo contrato, com as mesmas condições", type: "checkbox" }, { name: "reference", label: "Referência ou número do relatório", required: true, wide: true }, { name: "note", label: "Observação", type: "textarea" }],
    run: (v) => rpc("review_external_signature", { p_id: e.id, p: { result: v.result, code: v.code, signers: v.signers.split("|").filter(Boolean), contentMatches: v.match === "1", reference: v.reference, note: v.note } }),
  });

  return (
    <ModulePage module="external_signature" tour="extsign" query={query} actions={allowed("operate") && <Button data-tour="extsign-new" onClick={start}><PenLine /> Novo documento</Button>}>
      <Card className="mb-5 p-4" data-tour="extsign-how">
        <h2 className="font-semibold">Como funciona</h2>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-muted"><li>Gere o PDF aqui. Ele sai com código e versão no rodapé.</li><li>Cada pessoa assina no portal com a própria conta GOV.BR prata ou ouro e devolve o arquivo. Nunca peça login, senha ou código de ninguém.</li><li>Envie o PDF assinado e confira no VALIDAR do ITI. Só conclui com resultado aprovado, código certo e todos os signatários.</li></ol>
        <div className="mt-3 flex flex-wrap gap-2"><Button asChild size="sm" variant="outline"><a href={PORTAL} target="_blank" rel="noopener noreferrer"><ExternalLink /> Portal de assinatura</a></Button><Button asChild size="sm" variant="outline"><a href={VALIDAR} target="_blank" rel="noopener noreferrer"><ExternalLink /> VALIDAR</a></Button></div>
        <p className="mt-3 text-xs text-muted">Imagem, selfie ou assinatura desenhada não é certificado digital. A aceitação do documento depende do caso: consulte o jurídico.</p>
      </Card>
      <Section title="Documentos" tour="extsign-list"><ItemList empty={{ title: "Nenhum documento neste fluxo", description: "Assinatura própria e Autentique continuam na página da locação." }} items={list.map((e) => ({
        id: e.id, title: data!.contracts.find((k) => k.id === e.contract_id)?.clientName ?? "Contrato", detail: <><span className="font-mono text-xs">{e.document_code}</span> · gerado em {when(e.created_at)}<span className="block">Signatários: {e.expected_signers.map((s) => s.name).join(", ")}</span>{e.checks.map((c, i) => <span key={i} className="block">{when(c.at)}: {STATUS[c.status]?.[0]} · {c.reference}{c.missing?.length ? ` · falta ${c.missing.map((m) => m.name).join(", ")}` : ""}</span>)}</>, state: <State map={STATUS} value={e.status} />,
        actions: <><Button size="sm" variant="ghost" onClick={() => open(e.original_path)}><FileDown /> PDF para assinar</Button>{e.signed_path && <Button size="sm" variant="ghost" onClick={() => open(e.signed_path)}><FileDown /> PDF assinado</Button>}{["waiting", "partial", "inconclusive", "checking"].includes(e.status) && allowed("operate") && <Button size="sm" variant={e.status === "waiting" ? "primary" : "outline"} onClick={() => upload(e)}><Upload /> Enviar assinado</Button>}{["checking", "partial", "inconclusive"].includes(e.status) && allowed("settings") && <Button size="sm" onClick={() => check(e)}>Registrar conferência</Button>}{!["completed", "cancelled"].includes(e.status) && allowed("operate") && <Button size="sm" variant="ghost" onClick={() => action.open({ title: "Cancelar este fluxo", danger: true, submit: "Cancelar fluxo", description: "O contrato volta a poder ser assinado pelos outros meios.", run: () => rpc("cancel_external_signature", { p_id: e.id }) })}>Cancelar</Button>}</>,
      }))} /></Section>
      {action.dialog}
    </ModulePage>
  );
}

import { pdfIssuer } from "@/lib/server/org-logo";
import { documentCode } from "@/lib/contract-review";
import { contractPdf } from "@/lib/pdf";
import { sha256, stampPdf } from "@/lib/server/dossier";
import { brand, scoped } from "@/lib/server/org-context";
import { serviceDb } from "@/lib/server/push";
import { contractFile } from "@/lib/server/signature/service";
import { HttpError, errorResponse, requireStaff } from "@/lib/server/supabase";
import { fromRow } from "@/repositories/mapping";
import type { Contract } from "@/types";

/** POST → gera o PDF com código e versão e abre a assinatura externa. Não chama nenhum serviço do GOV.BR. */
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const POST = scoped(async function POST(_request: Request, ctx: RouteContext<"/api/contracts/[id]/external">) {
  try {
    const { supabase, orgId } = await requireStaff("operate");
    const { id } = await ctx.params, db = serviceDb();
    const { data: row } = await db.from("contracts").select("*").eq("id", id).maybeSingle();
    if (!row) throw new HttpError(404, "Contrato não encontrado.");
    const contract = fromRow<Contract>(row), { count } = await db.from("external_signatures").select("id", { count: "exact", head: true }).eq("organization_id", orgId).eq("contract_id", id);
    const code = documentCode(contract.id, (count ?? 0) + 1, contract.contentHash ?? sha256(contract.content));
    const file = await contractFile(db, contract);
    // O portal oficial confere PDF: contrato em Word sai pela versão em texto.
    const pdf = await stampPdf(file.ext === "pdf" ? file.bytes : await contractPdf(contract, await pdfIssuer()), code);
    const path = `${orgId}/contracts/${id}/externa/${code}.pdf`;
    const up = await db.storage.from("documentos").upload(path, pdf, { contentType: "application/pdf", upsert: true });
    if (up.error) throw new HttpError(502, "Não foi possível guardar o PDF. Tente de novo.");
    const { data, error } = await supabase.rpc("start_external_signature", { p_contract: id, p_code: code, p_path: path, p_sha: sha256(pdf), p_signers: [{ id: "client", name: contract.clientName }, { id: "company", name: contract.companySigner || brand().legalName }] });
    if (error) throw new HttpError(409, error.message);
    return Response.json({ id: data, code });
  } catch (e) {
    return errorResponse(e);
  }
});

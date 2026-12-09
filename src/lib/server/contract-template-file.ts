import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { docxText, fillDocx } from "./docx";
import { HttpError } from "./supabase";

export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/**
 * Preenche o DOCX original anexado pela locadora com os valores resolvidos.
 * Mesma função na emissão (gera o texto do contrato) e no envio à Autentique (gera o arquivo):
 * o arquivo enviado é sempre reconstruído a partir do modelo + snapshot gravados no contrato.
 */
export async function fillTemplateDocx(db: SupabaseClient, templateId: string, snapshot: Record<string, string>) {
  const { data: template } = await db.from("contract_templates").select("id,name,file_path,file_type,file_hash,current_version").eq("id", templateId).maybeSingle();
  if (!template) throw new HttpError(404, "Modelo de contrato não encontrado. Gere um novo contrato.");
  if (template.file_type !== "docx") throw new HttpError(422, "O modelo em PDF não pode ser preenchido automaticamente. Anexe o mesmo contrato em Word (.docx) em Configurações → Modelos de contrato.");
  const { data: blob } = await db.storage.from("documentos").download(template.file_path);
  if (!blob) throw new HttpError(404, "Arquivo do modelo de contrato não encontrado.");
  const original = new Uint8Array(await blob.arrayBuffer());
  if (createHash("sha256").update(original).digest("hex") !== template.file_hash) throw new HttpError(409, "O arquivo do modelo de contrato foi alterado. Anexe o modelo novamente.");
  const { bytes, unmatched } = fillDocx(original, snapshot);
  return { template, bytes, text: docxText(bytes), unmatched };
}

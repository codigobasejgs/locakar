import { dossierPdf, dossierZip, sha256, type Manifest } from "@/lib/server/dossier";
import { brand, globalDb, runWithOrg, loadOrg, scoped } from "@/lib/server/org-context";
import { HttpError, errorResponse, serverSupabase } from "@/lib/server/supabase";

/**
 * GET /api/casos/<id>/leitura (PDF) ou /originais (ZIP). Vale para a equipe e para o advogado convidado:
 * quem decide é a função case_export_manifest, com a sessão da própria pessoa (escopo, prazo e revogação).
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;
const MAX = 200 * 1024 * 1024;

export const GET = scoped(async function GET(_request: Request, ctx: RouteContext<"/api/casos/[id]/[kind]">) {
  try {
    const { id, kind } = await ctx.params;
    if (!/^[0-9a-f-]{36}$/i.test(id) || !["leitura", "originais"].includes(kind)) throw new HttpError(404, "Pacote não encontrado.");
    const sb = await serverSupabase();
    const { data: claims } = await sb.auth.getClaims();
    if (!claims?.claims?.sub) throw new HttpError(401, "Sessão expirada. Entre novamente.");
    const { data, error } = await sb.rpc("case_export_manifest", { p_case: id, p_kind: kind === "leitura" ? "reading" : "originals" });
    if (error || !data) throw new HttpError(403, "Seu acesso não permite exportar este caso.");
    const manifest = data as Manifest, db = globalDb(), at = new Date().toISOString();
    const { data: row } = await db.from("legal_cases").select("organization_id").eq("id", id).single();
    const org = await loadOrg(row!.organization_id as string);
    return await runWithOrg({ org: org! }, async () => {
      let bytes: Uint8Array, index: unknown = [];
      if (kind === "leitura") bytes = await dossierPdf(manifest, brand().name, at);
      else {
        if (manifest.files.reduce((n, f) => n + f.size, 0) > MAX) throw new HttpError(413, "Os originais passam de 200 MB. Baixe em partes pelos anexos do caso.");
        const out = await dossierZip(manifest, async (f) => { const { data: blob } = await db.storage.from(f.bucket).download(f.path); return blob ? new Uint8Array(await blob.arrayBuffer()) : null; }, at);
        bytes = out.zip; index = out.index;
      }
      await db.from("case_exports").insert({ organization_id: org!.id, case_id: id, kind: kind === "leitura" ? "reading" : "originals", manifest: { files: index, events: manifest.timeline.events.length, gaps: manifest.timeline.gaps.length }, sha256: sha256(bytes), expires_at: at, created_by: claims.claims.sub });
      return new Response(Buffer.from(bytes), { headers: { "Content-Type": kind === "leitura" ? "application/pdf" : "application/zip", "Content-Disposition": `attachment; filename="caso-${manifest.case.number}-${kind}.${kind === "leitura" ? "pdf" : "zip"}"`, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } });
    });
  } catch (e) {
    return errorResponse(e);
  }
});

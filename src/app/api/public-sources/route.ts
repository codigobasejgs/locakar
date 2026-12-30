import { globalDb, scoped } from "@/lib/server/org-context";
import { publicSource, type SourceKey } from "@/lib/server/public-sources";
import { serviceDb } from "@/lib/server/push";
import { HttpError, errorResponse, requireStaff } from "@/lib/server/supabase";

/** GET ?source=municipios&param=SP | ?source=feriados&param=2027 — equipe, módulo ligado e fonte não desligada pela locadora. */
export const dynamic = "force-dynamic";
export const GET = scoped(async function GET(request: Request) {
  try {
    const { orgId } = await requireStaff("read");
    const q = new URL(request.url).searchParams, source = q.get("source") as SourceKey;
    const { data: mod } = await serviceDb().from("org_modules").select("enabled,settings").eq("organization_id", orgId).eq("module", "public_sources").maybeSingle();
    if (!mod?.enabled) throw new HttpError(403, "Este recurso não está ativo para a sua locadora.");
    if ((mod.settings as Record<string, unknown> | null)?.[source] === false) throw new HttpError(403, "Esta fonte está desligada nas configurações.");
    return Response.json(await publicSource(globalDb(), source, q.get("param") ?? ""), { headers: { "Cache-Control": "private, max-age=3600" } });
  } catch (e) {
    return errorResponse(e);
  }
});

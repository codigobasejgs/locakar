import { updateFipeBatch } from "@/lib/server/fipe";
import { scoped } from "@/lib/server/org-context";

/** Referências FIPE: execução própria, sem disputar tempo com os alertas das locadoras. */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const GET = scoped(async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return Response.json({ error: "Não autorizado." }, { status: 401 });
  if (!process.env.SUPABASE_SECRET_KEY) return Response.json({ error: "SUPABASE_SECRET_KEY não configurada." }, { status: 500 });
  return Response.json(await updateFipeBatch(Date.now() + 50_000));
});

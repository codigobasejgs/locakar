import "server-only";
import { globalDb, loadOrg, scoped } from "@/lib/server/org-context";
import { HttpError, errorResponse, serverSupabase } from "@/lib/server/supabase";

export const dynamic = "force-dynamic";

const cleanSlug = (raw: string) =>
  raw
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 38)
    .replace(/-+$/g, "");

/** Resolve o userId autenticado por cookie de sessão ou por header Authorization: Bearer (evita corrida logo após signUp). */
async function authenticatedUserId(request: Request): Promise<string | undefined> {
  const supabase = await serverSupabase();
  const { data: claims } = await supabase.auth.getClaims();
  const fromCookie = claims?.claims?.sub as string | undefined;
  if (fromCookie) return fromCookie;
  const auth = request.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) return undefined;
  const { data } = await globalDb().auth.getUser(token);
  return data.user?.id;
}

/** Cadastro self-service de nova locadora (e recuperação automática após confirmação de e-mail). */
export const POST = scoped(async function POST(request: Request) {
  try {
    const userId = await authenticatedUserId(request);
    if (!userId) throw new HttpError(401, "Crie uma conta e confirme seu e-mail para cadastrar sua locadora.");

    const db = globalDb();
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

    // Recuperação automática: dono confirmou o e-mail ou entrou no painel antes de concluir a criação da organização.
    if (body.autoRecover === true) {
      const { data: member } = await db.from("memberships").select("organization_id").eq("user_id", userId).limit(1);
      if (member?.length) return Response.json({ ok: true, org: await loadOrg(String(member[0].organization_id)) });

      const { data: userRes } = await db.auth.admin.getUserById(userId);
      const user = userRes.user;
      if (!user?.email_confirmed_at) throw new HttpError(409, "Confirme seu e-mail para ativar sua locadora.");

      // Clientes do aplicativo do locatário (cadastrados em `clients` por auth_user_id ou e-mail sem pending_org_name) não viram locadoras.
      const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
      const rawName = String(meta.pending_org_name || meta.name || "").trim().slice(0, 80);
      if (rawName.length < 2) throw new HttpError(404, "Complete o cadastro da sua locadora.");
      if (!meta.pending_org_name && user.email) {
        const { data: asClient } = await db.from("clients").select("id").ilike("email", user.email).limit(1);
        if (asClient?.length) throw new HttpError(403, "Esta conta pertence a um cliente locatário.");
      }

      let baseSlug = cleanSlug(String(meta.pending_org_slug || rawName));
      if (baseSlug.length < 3) baseSlug = `locadora-${userId.slice(0, 6)}`;
      const phone = meta.pending_org_phone ? String(meta.pending_org_phone).replace(/\D/g, "").slice(0, 15) || null : null;

      for (let attempt = 0; attempt < 5; attempt++) {
        const candidate = attempt === 0 ? baseSlug : `${baseSlug.slice(0, 33)}-${attempt + 1}`;
        const { data: orgId, error } = await db.rpc("create_organization", { p_user: userId, p_name: rawName, p_slug: candidate, p_phone: phone });
        if (!error && orgId) return Response.json({ ok: true, org: await loadOrg(String(orgId)), redirect: "/admin" });
        if (error?.code !== "23505") throw new HttpError(400, error?.message ?? "Não foi possível ativar a locadora.");
      }
      throw new HttpError(409, "Endereço da locadora já em uso. Conclua em /plataforma/cadastro.");
    }

    const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
    const { data: allowed } = await db.rpc("hit_rate_limit", { p_key: `reg:${ip}`, p_max: 5, p_window: "10 minutes" });
    if (!allowed) throw new HttpError(429, "Muitas tentativas. Aguarde alguns minutos.");

    const name = String(body.name || "").trim().slice(0, 80);
    const slug = cleanSlug(String(body.slug || ""));
    const phone = body.phone ? String(body.phone).replace(/\D/g, "").slice(0, 15) || null : null;
    if (name.length < 2) throw new HttpError(400, "Informe o nome da locadora.");
    if (!/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/.test(slug)) {
      throw new HttpError(400, "O endereço da locadora deve ter entre 3 e 40 letras minúsculas, números e hífens.");
    }

    const { data: existing } = await db.from("memberships").select("organizations(name)").eq("user_id", userId).limit(1);
    if (existing?.length && body.confirmExisting !== true) {
      const current = (existing[0] as unknown as { organizations: { name: string } | null }).organizations?.name ?? "outra locadora";
      return Response.json({ needsConfirm: true, current }, { status: 409 });
    }

    const { data: orgId, error } = await db.rpc("create_organization", { p_user: userId, p_name: name, p_slug: slug, p_phone: phone });
    if (error) {
      if (error.code === "23505") throw new HttpError(409, "Este endereço já está em uso. Escolha outro.");
      throw new HttpError(400, error.message);
    }
    const org = await loadOrg(orgId as string);
    return Response.json({ ok: true, org, redirect: "/admin" });
  } catch (e) {
    return errorResponse(e);
  }
});

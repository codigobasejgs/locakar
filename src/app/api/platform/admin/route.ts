import "server-only";
import { revalidatePath } from "next/cache";
import { globalDb, scoped } from "@/lib/server/org-context";
import { HttpError, errorResponse, serverSupabase } from "@/lib/server/supabase";
import { resolvePrice, type SignupOffer, type SubscriptionTerms } from "@/lib/platform-billing";
import type { PlanRow } from "@/lib/plans";
import { PLAN_COLS } from "@/lib/server/platform-billing";
import type { OrgRole } from "@/types";
import { normalizeDoc } from "@/lib/utils";
import { COST_KINDS, platformEconomics, type EconCost, type EconInvoice, type EconOrg } from "@/lib/books";
import { isModuleKey } from "@/lib/modules";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = ["active", "trial", "past_due", "suspended", "cancelled"];
const ROLES: OrgRole[] = ["owner", "admin", "manager", "finance", "operator", "viewer"];
const SLUG = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;

/** Sessão do usuário + conferência no banco (platform_admins). Depois disso: service role sem escopo. */
async function requireSuperAdmin() {
  const supabase = await serverSupabase();
  const { data: claims } = await supabase.auth.getClaims();
  const userId = claims?.claims?.sub as string | undefined;
  if (!userId) throw new HttpError(401, "Sessão expirada.");
  const { data: ok } = await supabase.rpc("is_platform_admin");
  if (!ok) throw new HttpError(403, "Acesso restrito ao Super Admin da plataforma.");
  return { userId, db: globalDb(), session: supabase };
}

const fail = (error: { message: string } | null) => {
  if (error) throw new HttpError(400, error.message);
};
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** Condição de preço de cada locadora e o que precisa de decisão. Só leitura: nada é reajustado aqui. */
async function priceReview(db: ReturnType<typeof globalDb>) {
  const [orgs, subs, terms, plans, dup] = await Promise.all([
    db.from("organizations").select("id,name,slug,status,created_at"),
    db.from("subscriptions").select("organization_id,plan_id,trial_ends_at,current_period_end,signup_offer"),
    db.from("subscription_terms").select("id,organization_id,version,plan_id,price_cents,list_price_cents,kind,guarantee,accepted_at,status,source"),
    db.from("plans").select(PLAN_COLS),
    db.from("platform_invoices").select("organization_id").eq("exception", "cycle_already_paid"),
  ]);
  for (const r of [orgs, subs, terms, plans, dup]) fail(r.error);
  const plan = new Map((plans.data as unknown as PlanRow[]).map((p) => [p.id, p]));
  const sub = new Map((subs.data ?? []).map((s) => [s.organization_id as string, s]));
  const best = [...plan.values()].find((p) => p.highlight) ?? null;
  return (orgs.data ?? []).map((o) => {
    const s = sub.get(o.id as string);
    const own = ((terms.data ?? []) as (SubscriptionTerms & { organization_id: string; source: string })[]).filter((t) => t.organization_id === o.id);
    // Em teste ainda não há plano pago: avalia o plano em destaque, que é o oferecido.
    const target = plan.get(s?.plan_id as string)?.price_cents != null ? plan.get(s!.plan_id as string)! : best;
    const next = target ? resolvePrice({ plan: target, terms: own, signupOffer: s?.signup_offer as SignupOffer | null, orgStatus: o.status as string }) : null;
    const active = own.find((t) => t.status === "active") ?? null;
    return { id: o.id, name: o.name, status: o.status, planId: target?.id ?? null, terms: active, next, duplicates: (dup.data ?? []).filter((d) => d.organization_id === o.id).length, needsDecision: next?.status === "review" || active?.guarantee === "review" };
  });
}

/** Economia da plataforma (item 29): preço contratado, faturas, custos informados e fila. Só leitura. */
async function economics(db: ReturnType<typeof globalDb>, session: Awaited<ReturnType<typeof serverSupabase>>, month: string) {
  const [orgs, subs, terms, invoices, costs, usage, queue] = await Promise.all([
    db.from("organizations").select("id,name,status,created_at,is_internal").order("name"), db.from("subscriptions").select("organization_id,plan_id,trial_ends_at,current_period_end"),
    db.from("subscription_terms").select("organization_id,price_cents").eq("status", "active"), db.from("platform_invoices").select("organization_id,plan_id,amount_cents,status,applied,created_at,paid_at").limit(20000),
    db.from("platform_costs").select("id,month,kind,organization_id,cents,source").eq("month", `${month}-01`).order("created_at"), db.rpc("platform_overview"), session.rpc("platform_jobs_overview"),
  ]);
  for (const r of [orgs, subs, terms, invoices, costs, usage]) fail(r.error);
  const by = <T extends { organization_id: unknown }>(rows: T[] | null, id: unknown) => rows?.find((r) => r.organization_id === id);
  const list = (orgs.data ?? []).map((o) => { const s = by(subs.data, o.id); return { ...o, plan_id: s?.plan_id ?? null, trial_ends_at: s?.trial_ends_at ?? null, current_period_end: s?.current_period_end ?? null, price_cents: by(terms.data, o.id)?.price_cents ?? null } as EconOrg; });
  return { econ: platformEconomics(list, (invoices.data ?? []) as EconInvoice[], (costs.data ?? []) as EconCost[], month), costs: costs.data ?? [], queue: queue.error ? null : queue.data, orgs: list.map((o) => ({ id: o.id, name: o.name, is_internal: Boolean(o.is_internal), vehicles: Number(((usage.data ?? []) as { id: string; vehicles: number }[]).find((u) => u.id === o.id)?.vehicles ?? 0) })) };
}

export const GET = scoped(async function GET(request: Request) {
  try {
    const { db, userId, session } = await requireSuperAdmin();
    const params = new URL(request.url).searchParams;
    const orgId = params.get("org");
    if (params.get("view") === "price_review") return Response.json({ rows: await priceReview(db) });

    if (params.get("view") === "economics") {
      const month = params.get("month") ?? "";
      if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) throw new HttpError(400, "Mês inválido.");
      return Response.json(await economics(db, session, month));
    }
    if (params.get("view") === "modules") {
      if (!UUID.test(orgId ?? "")) throw new HttpError(400, "Locadora inválida.");
      const { data, error } = await db.from("org_modules").select("module").eq("organization_id", orgId!).eq("enabled", true);
      fail(error);
      return Response.json({ modules: (data ?? []).map((m) => m.module) });
    }

    // Detalhe de uma locadora: equipe com e-mail.
    if (orgId) {
      if (!UUID.test(orgId)) throw new HttpError(400, "Locadora inválida.");
      const { data: members, error } = await db.rpc("platform_org_members", { p_org: orgId });
      fail(error);
      return Response.json({ members: members ?? [] });
    }

    const [overview, plans, admins, config, audit, help] = await Promise.all([
      db.rpc("platform_overview"),
      db.from("plans").select("id, name, active, entitlements, price_cents, promo_price_cents, promo_active, promo_label, promo_ends_at, promo_guarantee, highlight, sort").order("sort"),
      db.rpc("platform_admin_list"),
      db.from("platform_config").select("trial_days, grace_days").eq("id", 1).maybeSingle(),
      db.from("platform_audit").select("id, actor_id, action, organization_id, details, created_at").order("created_at", { ascending: false }).limit(50),
      // Opcional: se a migração da ajuda ainda não rodou, o painel segue funcionando sem este bloco.
      db.rpc("help_report", { p_days: 30 }),
    ]);
    fail(overview.error);
    return Response.json({
      me: userId,
      organizations: overview.data ?? [],
      plans: plans.data ?? [],
      admins: admins.data ?? [],
      config: config.data ?? { trial_days: 30, grace_days: 7 },
      audit: audit.data ?? [],
      help: help.error ? null : help.data,
    });
  } catch (e) {
    return errorResponse(e);
  }
});

export const POST = scoped(async function POST(request: Request) {
  try {
    const { db, userId, session } = await requireSuperAdmin();
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || "");
    const orgId = String(body.organizationId || "");
    const now = new Date().toISOString();
    const log = (details: Record<string, unknown> = {}, org: string | null = orgId || null) =>
      db.from("platform_audit").insert({ actor_id: userId, action, organization_id: org, details });
    const needOrg = () => {
      if (!UUID.test(orgId)) throw new HttpError(400, "Locadora inválida.");
    };
    const userByEmail = async () => {
      const email = str(body.email, 120).toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, "E-mail inválido.");
      const { data } = await db.rpc("platform_user_id", { p_email: email });
      if (!data) throw new HttpError(404, "Nenhuma conta com este e-mail. A pessoa precisa se cadastrar antes.");
      return { id: data as string, email };
    };

    switch (action) {
      // Pela sessão da pessoa: o banco confere de novo se é Super Admin, exige motivo e grava a auditoria.
      case "module": {
        needOrg();
        if (!isModuleKey(body.module)) throw new HttpError(400, "Recurso inválido.");
        fail((await session.rpc("set_org_module", { p_org: orgId, p_module: body.module, p_enabled: body.enabled === true, p_reason: str(body.reason, 300) })).error);
        break;
      }
      case "internal": {
        needOrg();
        fail((await db.from("organizations").update({ is_internal: body.internal === true, updated_at: now }).eq("id", orgId)).error);
        await log({ internal: body.internal === true });
        break;
      }
      case "cost_add": {
        const month = str(body.month, 7), cents = Number(body.cents), source = str(body.source, 200), kind = str(body.kind, 20);
        if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month) || !Number.isInteger(cents) || cents < 0 || cents > 1_000_000_000 || source.length < 3 || !(kind in COST_KINDS)) throw new HttpError(400, "Confira mês, tipo, valor e origem do custo.");
        if (orgId) needOrg();
        fail((await db.from("platform_costs").insert({ month: `${month}-01`, kind, organization_id: orgId || null, cents, source, created_by: userId })).error);
        await log({ month, kind, cents, source });
        break;
      }
      case "cost_remove": {
        const cost = String(body.id ?? "");
        if (!UUID.test(cost)) throw new HttpError(400, "Custo inválido.");
        const { data: gone, error } = await db.from("platform_costs").delete().eq("id", cost).select("month,kind,cents,source");
        fail(error);
        if (gone?.length) await log(gone[0], null);
        break;
      }
      case "status": {
        needOrg();
        const status = String(body.status);
        if (!STATUSES.includes(status)) throw new HttpError(400, "Status inválido.");
        fail((await db.from("organizations").update({ status, updated_at: now }).eq("id", orgId)).error);
        await log({ status });
        break;
      }
      case "plan": {
        needOrg();
        const planId = String(body.planId);
        if (!/^[a-z0-9_-]{2,40}$/.test(planId)) throw new HttpError(400, "Plano inválido.");
        fail((await db.from("subscriptions").upsert({ organization_id: orgId, plan_id: planId, updated_at: now })).error);
        await log({ planId });
        break;
      }
      case "plan_price": {
        // Preço de tabela, promoção e selo de cada plano (sem mexer no código). Recursos continuam nas features do plano.
        const planId = String(body.planId || "");
        if (!/^[a-z0-9_-]{2,40}$/.test(planId)) throw new HttpError(400, "Plano inválido.");
        const cents = (v: unknown) => (v === null || v === "" ? null : Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 10_000_000 ? Number(v) : NaN);
        const price = cents(body.priceCents), promo = cents(body.promoPriceCents);
        if (Number.isNaN(price) || Number.isNaN(promo)) throw new HttpError(400, "Valores em centavos, de 0 a 100.000,00.");
        const promoActive = Boolean(body.promoActive);
        if (promoActive && (promo == null || price == null || promo >= price)) throw new HttpError(400, "Promoção ativa exige preço promocional menor que o de tabela.");
        const guarantee = String(body.promoGuarantee ?? "none");
        if (!["none", "while_active", "review"].includes(guarantee)) throw new HttpError(400, "Condição de continuidade inválida.");
        const endsRaw = str(body.promoEndsAt, 40);
        const ends = endsRaw ? new Date(endsRaw) : null;
        if (ends && Number.isNaN(ends.getTime())) throw new HttpError(400, "Data de fim da promoção inválida.");
        const patch = { price_cents: price, promo_price_cents: promo, promo_active: promoActive, promo_label: str(body.promoLabel, 60) || null, promo_ends_at: ends?.toISOString() ?? null, ...(body.promoGuarantee === undefined ? {} : { promo_guarantee: guarantee }) };
        const { data: updated, error } = await db.from("plans").update(patch).eq("id", planId).select("id");
        fail(error);
        if (!updated?.length) throw new HttpError(404, "Plano não encontrado.");
        await log({ planId, ...patch }, null);
        revalidatePath("/plataforma");
        break;
      }
      case "decide_terms": {
        // Caso em revisão (ou condição negociada): registra nova versão com motivo. Faturas antigas não mudam.
        needOrg();
        const { data, error } = await db.rpc("decide_subscription_terms", { p_org: orgId, p_actor: userId, p_plan: String(body.planId ?? ""), p_price: Number(body.priceCents), p_guarantee: String(body.guarantee ?? ""), p_reason: str(body.reason, 400) });
        fail(error);
        return Response.json({ ok: true, termsId: data });
      }
      case "extend_trial": {
        needOrg();
        const days = Number(body.days);
        if (!Number.isInteger(days) || days < 1 || days > 365) throw new HttpError(400, "Informe de 1 a 365 dias.");
        const { data: sub } = await db.from("subscriptions").select("trial_ends_at").eq("organization_id", orgId).maybeSingle();
        // Soma a partir do fim atual (se ainda no futuro) ou de hoje.
        const base = Math.max(Date.now(), sub?.trial_ends_at ? new Date(sub.trial_ends_at).getTime() : 0);
        const trialEnds = new Date(base + days * 86_400_000).toISOString();
        fail((await db.from("subscriptions").update({ trial_ends_at: trialEnds, updated_at: now }).eq("organization_id", orgId)).error);
        // Teste vencido/suspenso volta a funcionar; locadora ativa (pagante) continua ativa.
        await db.from("organizations").update({ status: "trial", updated_at: now }).eq("id", orgId).in("status", ["past_due", "suspended"]);
        await log({ days, trialEnds });
        break;
      }
      case "update_org": {
        needOrg();
        const patch: Record<string, unknown> = { updated_at: now };
        const name = str(body.name, 80);
        if (name.length < 2) throw new HttpError(400, "Nome muito curto.");
        patch.name = name;
        const slug = str(body.slug, 40).toLowerCase();
        if (!SLUG.test(slug)) throw new HttpError(400, "Endereço: 3 a 40 letras minúsculas, números e hífens.");
        patch.slug = slug;
        for (const k of ["legal_name", "email", "phone", "whatsapp"] as const) patch[k] = str(body[k], 120) || null;
        patch.document = normalizeDoc(str(body.document, 20)) || null;
        const { error } = await db.from("organizations").update(patch).eq("id", orgId);
        if (error?.code === "23505") throw new HttpError(409, "Este endereço já está em uso.");
        fail(error);
        await log({ name, slug });
        break;
      }
      case "add_member": {
        needOrg();
        const role = String(body.role) as OrgRole;
        if (!ROLES.includes(role)) throw new HttpError(400, "Função inválida.");
        const u = await userByEmail();
        fail((await db.from("memberships").upsert({ organization_id: orgId, user_id: u.id, role, invited_by: userId })).error);
        await log({ email: u.email, role });
        break;
      }
      case "member_role": {
        needOrg();
        const role = String(body.role) as OrgRole;
        const target = String(body.userId || "");
        if (!ROLES.includes(role) || !UUID.test(target)) throw new HttpError(400, "Dados inválidos.");
        fail((await db.from("memberships").update({ role }).eq("organization_id", orgId).eq("user_id", target)).error);
        await log({ userId: target, role });
        break;
      }
      case "remove_member": {
        needOrg();
        const target = String(body.userId || "");
        if (!UUID.test(target)) throw new HttpError(400, "Usuário inválido.");
        const { data: owners } = await db.from("memberships").select("user_id").eq("organization_id", orgId).eq("role", "owner");
        if (owners?.length === 1 && owners[0].user_id === target) {
          throw new HttpError(400, "Este é o único proprietário. Defina outro proprietário antes de remover.");
        }
        fail((await db.from("memberships").delete().eq("organization_id", orgId).eq("user_id", target)).error);
        await db.from("user_preferences").update({ active_organization_id: null, updated_at: now }).eq("user_id", target).eq("active_organization_id", orgId);
        await log({ userId: target });
        break;
      }
      case "support_access": {
        // Entra no painel da locadora como administrador. Fica visível na equipe dela e na auditoria;
        // "Sair do suporte" remove o acesso.
        needOrg();
        const { data: mine } = await db.from("memberships").select("role").eq("organization_id", orgId).eq("user_id", userId).maybeSingle();
        if (!mine) fail((await db.from("memberships").insert({ organization_id: orgId, user_id: userId, role: "admin", invited_by: userId })).error);
        fail((await db.from("user_preferences").upsert({ user_id: userId, active_organization_id: orgId, updated_at: now })).error);
        await log({ alreadyMember: Boolean(mine) });
        return Response.json({ ok: true, redirect: "/admin" });
      }
      case "add_admin": {
        const u = await userByEmail();
        fail((await db.from("platform_admins").upsert({ user_id: u.id })).error);
        await log({ email: u.email }, null);
        break;
      }
      case "remove_admin": {
        const target = String(body.userId || "");
        if (target === userId) throw new HttpError(400, "Você não pode remover o seu próprio acesso de Super Admin.");
        fail((await db.from("platform_admins").delete().eq("user_id", target)).error);
        await log({ userId: target }, null);
        break;
      }
      case "config": {
        const trial = Number(body.trialDays);
        const grace = Number(body.graceDays);
        if (!Number.isInteger(trial) || trial < 0 || trial > 365 || !Number.isInteger(grace) || grace < 0 || grace > 90) {
          throw new HttpError(400, "Teste: 0 a 365 dias. Carência: 0 a 90 dias.");
        }
        fail((await db.from("platform_config").update({ trial_days: trial, grace_days: grace, updated_at: now }).eq("id", 1)).error);
        await log({ trial, grace }, null);
        break;
      }
      case "delete_org": {
        needOrg();
        const { data: org } = await db.from("organizations").select("slug, name").eq("id", orgId).maybeSingle();
        if (!org) throw new HttpError(404, "Locadora não encontrada.");
        if (str(body.confirm, 40) !== org.slug) throw new HttpError(400, `Digite exatamente "${org.slug}" para confirmar.`);
        const { data: removed, error } = await db.rpc("platform_delete_organization", { p_org: orgId });
        fail(error);
        // ponytail: arquivos no Storage ({orgId}/...) ficam órfãos; limpar pelo painel do Supabase se precisar do espaço.
        await log({ slug: org.slug, name: org.name, removed });
        return Response.json({ ok: true, removed });
      }
      default:
        throw new HttpError(400, "Ação inválida.");
    }
    return Response.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
});

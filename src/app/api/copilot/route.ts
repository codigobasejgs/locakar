import { parseMessage } from "@/lib/copilot/parse";
import { loadCopilotConfig, runCopilot, toCard, type OutgoingCard } from "@/lib/server/copilot";
import { runCustomerBot } from "@/lib/server/customer-bot";
import { copilotAiKey } from "@/lib/server/copilot-ai";
import { requireOrg, scoped } from "@/lib/server/org-context";
import { hasPlanFeature, requirePlanFeature } from "@/lib/server/plan";
import { serviceDb } from "@/lib/server/push";
import { HttpError, errorResponse, requireStaff } from "@/lib/server/supabase";
import { audit, clientIp } from "@/lib/server/tenant";
import { evo, isWhatsAppEnabled, whatsAppInstance } from "@/lib/server/whatsapp";
import { sendEvolutionCard } from "@/lib/server/whatsapp-inbox";
import { toWhatsAppNumber } from "@/lib/utils";

/**
 * Copiloto Frota Easy (painel). Somente dono/administrador (permissão "integrations").
 * GET → configuração + estado do WhatsApp da locadora (Evolution API v2; a conexão fica em "WhatsApp das notificações").
 * POST { action: save | test | simulate }. O motor Whaileys foi desligado em 11/12/2026: connect/disconnect respondem 410.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Estado do número da locadora na Evolution (é por ele que o Copiloto e o autoatendimento respondem). */
async function state() {
  if (!isWhatsAppEnabled()) return { engine: false as const };
  try {
    const r = await evo(`/instance/connectionState/${encodeURIComponent(whatsAppInstance())}`);
    return { engine: true as const, state: r.json?.instance?.state === "open" ? "open" : "closed" };
  } catch { return { engine: true as const, state: "error", error: "Servidor do WhatsApp não respondeu." }; }
}

export const GET = scoped(async function GET() {
  try {
    await requireStaff("integrations");
    const cfg = await loadCopilotConfig();
    // IA só no plano com ai_copilot: o painel mostra "somente botões" e o card de upgrade.
    const aiPlan = await hasPlanFeature(requireOrg().org.id, "ai_copilot");
    const ai = aiPlan ? await copilotAiKey() : null;
    return Response.json({ aiPlan, config: { enabled: cfg.enabled, mode: cfg.mode, level: cfg.level, adminPhones: cfg.admin_phones, customerBot: Boolean(cfg.customer_bot_enabled), chargeButtons: Boolean(cfg.charge_buttons_enabled), customerRate: cfg.customer_rate_per_hour ?? 30 }, aiAvailable: Boolean(ai), aiProvider: ai?.provider ?? null, session: await state() });
  } catch (e) {
    return errorResponse(e);
  }
});

export const POST = scoped(async function POST(request: Request) {
  try {
    const { userId } = await requireStaff("integrations");
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const cfg = await loadCopilotConfig();
    const db = serviceDb();

    if (body.action === "save" || body.action === "simulate" || body.action === "test") await requirePlanFeature("whatsapp_buttons");

    if (body.action === "save") {
      const level = Number(body.level), mode = body.mode;
      if (![1, 2, 3].includes(level) || (mode !== "buttons" && mode !== "hybrid")) throw new HttpError(400, "Nível ou modo inválido.");
      const phones = Array.isArray(body.adminPhones) ? body.adminPhones.map((p) => toWhatsAppNumber(String(p))) : [];
      if (phones.some((p) => !p) || phones.length > 10) throw new HttpError(400, "Informe até 10 telefones válidos com DDD.");
      const rate = Number(body.customerRate ?? 30);
      if (!Number.isInteger(rate) || rate < 5 || rate > 200) throw new HttpError(400, "Limite de respostas por hora: entre 5 e 200.");
      const { error } = await db.from("copilot_config").update({ enabled: Boolean(body.enabled), level, mode, admin_phones: [...new Set(phones as string[])], customer_bot_enabled: Boolean(body.customerBot), charge_buttons_enabled: Boolean(body.customerBot) && Boolean(body.chargeButtons), customer_rate_per_hour: rate, updated_at: new Date().toISOString() }).eq("instance_key", cfg.instance_key);
      if (error) throw new HttpError(409, "Não foi possível salvar.");
      await audit({ actorType: "staff", actorId: userId, action: "copilot.config_saved", entity: "copilot_config", details: { level, mode, enabled: Boolean(body.enabled), phones: phones.length, customerBot: Boolean(body.customerBot), chargeButtons: Boolean(body.chargeButtons), rate }, ip: clientIp(request) });
      return Response.json({ ok: true });
    }

    if (body.action === "simulate") {
      const kind = body.kind === "action" || body.kind === "audio" || body.kind === "image" || body.kind === "document" ? body.kind : "text";
      const message = kind === "action" ? { buttonsResponseMessage: { selectedButtonId: String(body.id ?? "") } }
        : kind === "text" ? { conversation: String(body.text ?? "").slice(0, 1000) }
        : { [`${kind}Message`]: { mimetype: String(body.mimetype ?? "") } };
      const media = typeof body.data === "string" && body.data.length < 11_000_000 ? { mimetype: String(body.mimetype), data: body.data } : undefined;
      const replies: OutgoingCard[] = [];
      const phone = cfg.admin_phones[0] || "simulador";
      const prev = body.session && typeof body.session === "object" ? (body.session as { step?: unknown; data?: unknown }) : null;
      const session = prev && typeof prev.step === "string" && prev.data && typeof prev.data === "object" ? { step: prev.step.slice(0, 40), data: prev.data as Record<string, unknown> } : { step: "menu", data: {} };
      const opts = Array.isArray(session.data.opts) ? (session.data.opts as unknown[]).map(String) : [];
      // Simulador: sempre dry-run; nada é gravado nem enviado.
      if (body.as === "customer") {
        const testPhone = toWhatsAppNumber(String(body.phone ?? ""));
        if (!testPhone) throw new HttpError(400, "Informe o telefone de um cliente cadastrado para simular.");
        const cs = prev && typeof prev.step === "string" ? { step: prev.step.slice(0, 40), data: (prev.data as Record<string, unknown>) ?? {}, clientId: typeof (prev as { clientId?: unknown }).clientId === "string" ? (prev as { clientId: string }).clientId : null, verified: Boolean((prev as { verified?: unknown }).verified), locked: false } : undefined;
        const out = await runCustomerBot(parseMessage(message, opts), testPhone, cfg, { media, dryRun: true, session: cs, transport: async (c) => { replies.push(c); } });
        return Response.json({ replies, session: out.session });
      }
      const sim = await runCopilot(parseMessage(message, opts), { ok: true, who: "self", phone, replyTo: "" }, { media, dryRun: true, session, transport: async (c) => { replies.push(c); } });
      return Response.json({ replies, session: sim.session });
    }

    if (body.action === "connect" || body.action === "disconnect") {
      throw new HttpError(410, "O Copiloto não tem mais número próprio: ele responde pelo WhatsApp da locadora. Conecte em Configurações → WhatsApp das notificações.");
    }
    if (body.action === "test") {
      // Envia o card de teste a um gestor autorizado (o Copiloto só fala com eles).
      const to = toWhatsAppNumber(String(body.phone ?? "")) ?? cfg.admin_phones[0];
      if (!to || !cfg.admin_phones.includes(to)) throw new HttpError(400, "Cadastre e salve um gestor autorizado para receber o teste.");
      const card = toCard({ text: "✅ *Teste do Copiloto*\nSe os botões aparecerem abaixo, está tudo certo. Digite *menu* para começar.", buttons: [{ id: "menu", title: "🏠 Menu" }] });
      const sent = await sendEvolutionCard(`${to}@s.whatsapp.net`, card, true, false);
      await db.from("copilot_sessions").upsert({ phone: to, step: "menu", data: { opts: ["menu"] }, expires_at: new Date(Date.now() + 30 * 60_000).toISOString() }, { onConflict: "organization_id,phone" });
      return Response.json({ ok: true, buttons: sent === "native" });
    }
    throw new HttpError(400, "Ação inválida.");
  } catch (e) {
    return errorResponse(e);
  }
});

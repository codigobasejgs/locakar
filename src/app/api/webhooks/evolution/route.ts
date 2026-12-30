import { after } from "next/server";
import { isMenuCommand, parseMessage } from "@/lib/copilot/parse";
import { routeMessage, type IncomingKey } from "@/lib/copilot/guard";
import { loadCopilotConfig, runCopilot } from "@/lib/server/copilot";
import { runCustomerBot } from "@/lib/server/customer-bot";
import { loadOrg, runWithOrg, scoped } from "@/lib/server/org-context";
import { hasPlanFeature } from "@/lib/server/plan";
import { notifyStaff, serviceDb } from "@/lib/server/push";
import { isWhatsAppEnabled, whatsAppInstance } from "@/lib/server/whatsapp";
import { replyWithAi } from "@/lib/server/whatsapp-ai";
import { botMayReply, evolutionMedia, recordMessage, sendEvolutionCard, sendText, updateConversation, verifyEvolutionHook } from "@/lib/server/whatsapp-inbox";
import { isEvolutionButtonsActive, isHumanRequest, type CardLike } from "@/lib/whatsapp/evolution-cards";

/** Passa a conversa para a equipe: modo Humano (robô pausado), aviso no sino e confirmação ao cliente. */
async function handOffToHuman(jid: string, phone: string, name: string | null, transport: (card: CardLike) => Promise<void>) {
  await updateConversation("evolution", jid, { mode: "human" });
  await notifyStaff([{ type: "whatsapp.human", category: "reservations", severity: "warning", title: "Cliente pediu atendimento humano", body: `${name ?? "Cliente"} · ${phone}`, url: `/admin/conversas?c=${encodeURIComponent(jid)}`, dedupeKey: `human:${phone}:${new Date().toISOString().slice(0, 13)}` }], { companyAlert: false });
  await transport({ text: "🙋 Certo! Um atendente vai continuar esta conversa em instantes. Pode escrever sua dúvida aqui." });
}

/**
 * Webhook da Evolution API v2 (evento MESSAGES_UPSERT): único canal de WhatsApp do sistema.
 * - Gestor autorizado (admin_phones) → Copiloto, com confirmação 2FA por e-mail + token de 6 dígitos.
 * - Cliente/visitante → Central completa do aplicativo, com confirmação 2FA por número + e-mail + token de 6 dígitos
 *   e todos os botões visíveis de uma vez (sendButtons / sendCarousel, sem "Mais opções").
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface EvoMessage { key?: IncomingKey; pushName?: string | null; message?: (Record<string, unknown> & { base64?: unknown }) | null; messageTimestamp?: unknown }

export const POST = scoped(async function POST(request: Request) {
  if (!isWhatsAppEnabled()) return Response.json({ error: "disabled" }, { status: 503 });
  const url = new URL(request.url);
  const orgId = url.searchParams.get("org") ?? "";
  if (!verifyEvolutionHook(orgId, request.headers.get("x-evo-secret") ?? url.searchParams.get("token"))) return Response.json({ error: "unauthorized" }, { status: 401 });
  const raw = await request.text();
  if (raw.length > 12_000_000) return Response.json({ error: "payload muito grande" }, { status: 413 });
  let body: { event?: string; instance?: string; data?: EvoMessage | EvoMessage[] };
  try { body = JSON.parse(raw); } catch { return Response.json({ error: "payload inválido" }, { status: 400 }); }
  if (!/^messages[._]upsert$/i.test(body.event ?? "")) return Response.json({ ignored: true });
  const org = await loadOrg(orgId);
  if (!org) return Response.json({ ignored: true });

  return runWithOrg({ org }, async () => {
    if (body.instance !== whatsAppInstance()) return Response.json({ ignored: true });
    const list = (Array.isArray(body.data) ? body.data : body.data ? [body.data] : []).slice(0, 20);
    const buttonsPlan = await hasPlanFeature(org.id, "whatsapp_buttons");
    const aiPlan = buttonsPlan && (await hasPlanFeature(org.id, "ai_copilot"));
    const cfg = buttonsPlan ? await loadCopilotConfig() : null;
    const db = serviceDb();
    const jobs: (() => Promise<void>)[] = [];

    for (const m of list) {
      if (!m.key?.remoteJid || !m.key.id) continue;
      const jid = m.key.remoteJid;
      const msgId = m.key.id;
      const route = cfg ? routeMessage(m.key, { id: null, lid: null }, cfg.admin_phones, Boolean(cfg.customer_bot_enabled)) : null;

      if (cfg?.enabled && route?.to === "copilot" && route.who === "manager") {
        if (!/^[A-Za-z0-9._:-]{4,128}$/.test(msgId)) continue;
        const { error } = await db.from("copilot_messages").insert({ phone: route.phone, direction: "in", provider_id: msgId, kind: "in", text: null });
        if (error) continue;
        const { data: s } = await db.from("copilot_sessions").select("data").eq("phone", route.phone).gt("expires_at", new Date().toISOString()).maybeSingle();
        const numbered = Array.isArray((s?.data as { opts?: unknown } | null)?.opts) ? ((s!.data as { opts: string[] }).opts) : [];
        const ev = parseMessage(m.message, numbered);
        if (ev.kind === "ignored") continue;
        const who = { ok: true as const, who: route.who, phone: route.phone, replyTo: route.replyTo };
        jobs.push(async () => {
          const media = ev.kind === "audio" || ev.kind === "image" || ev.kind === "document" ? await evolutionMedia(m.key!, m.message, m.message?.base64) : undefined;
          await runCopilot(ev, who, { media, requireOtp: true, transport: (card) => sendEvolutionCard(jid, card, true, false).then(() => undefined) });
          const { data: old } = await db.from("copilot_messages").select("id").eq("phone", route.phone).order("created_at", { ascending: false }).range(50, 500);
          if (old?.length) await db.from("copilot_messages").delete().in("id", old.map((r) => r.id));
        });
        continue;
      }

      const saved = await recordMessage({ provider: "evolution", key: m.key, message: m.message, pushName: m.pushName, timestamp: m.messageTimestamp });
      if (!saved || m.key.fromMe || saved.mode === "human" || !cfg?.customer_bot_enabled || route?.to !== "customer") continue;
      // Conferido no instante do envio: se alguém assumiu a conversa enquanto a resposta era preparada, o robô se cala.
      const send = async (text: string) => { if (await botMayReply("evolution", jid)) await sendText("evolution", jid, text); };
      const sendAsHandOff = async (text: string) => { await sendText("evolution", jid, text); };
      const { data: s } = await db.from("customer_bot_sessions").select("data").eq("phone", route.phone).maybeSingle();
      const sessionData = (s?.data as { opts?: unknown } | null) ?? null;
      const numbered = Array.isArray(sessionData?.opts) ? (sessionData.opts as string[]) : [];
      const ev = parseMessage(m.message, numbered);
      if (ev.kind === "ignored") continue;
      if (isHumanRequest(ev)) {
        jobs.push(() => handOffToHuman(jid, route.phone, m.pushName ?? null, (card) => sendAsHandOff(card.text)));
        continue;
      }
      const native = isEvolutionButtonsActive(cfg.evolution_interactive, cfg.evolution_test_phones, saved.phone ?? route.phone);
      if (saved.mode === "ai" && aiPlan && ev.kind === "text" && !isMenuCommand(ev.text)) {
        jobs.push(() => replyWithAi("evolution", jid, route.phone, cfg.customer_rate_per_hour ?? 30, send));
      } else if (saved.mode === "buttons" || saved.mode === "ai") {
        jobs.push(async () => {
          const media = ev.kind === "image" || ev.kind === "document" ? await evolutionMedia(m.key!, m.message, m.message?.base64) : undefined;
          await runCustomerBot(ev, route.phone, cfg, { media, emailOtp: true, evolutionHandoff: native, transport: async (card) => { if (await botMayReply("evolution", jid)) await sendEvolutionCard(jid, card, native); } });
        });
      }
    }
    if (jobs.length) after(() => runWithOrg({ org }, async () => {
      for (const j of jobs) await j().catch((e) => console.error(`[evolution-inbox:${org.id}]`, (e as Error).message));
    }));
    return Response.json({ received: list.length });
  });
});

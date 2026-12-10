import { after } from "next/server";
import { isMenuCommand, parseMessage } from "@/lib/copilot/parse";
import { routeMessage, type IncomingKey } from "@/lib/copilot/guard";
import { loadCopilotConfig } from "@/lib/server/copilot";
import { runCustomerBot } from "@/lib/server/customer-bot";
import { loadOrg, runWithOrg, scoped } from "@/lib/server/org-context";
import { hasPlanFeature } from "@/lib/server/plan";
import { serviceDb } from "@/lib/server/push";
import { isWhatsAppEnabled, whatsAppInstance } from "@/lib/server/whatsapp";
import { replyWithAi } from "@/lib/server/whatsapp-ai";
import { recordMessage, sendEvolutionCard, sendText, verifyEvolutionHook } from "@/lib/server/whatsapp-inbox";
import { isEvolutionButtonsActive, isHumanRequest, pageOfButtons, parseMoreOffset, type CardLike, type CardOption } from "@/lib/whatsapp/evolution-cards";
import { notifyStaff } from "@/lib/server/push";
import { updateConversation } from "@/lib/server/whatsapp-inbox";

/** Passa a conversa para a equipe: modo Humano (robô pausado), aviso no sino e confirmação ao cliente. */
async function handOffToHuman(jid: string, phone: string, name: string | null, transport: (card: CardLike) => Promise<void>) {
  await updateConversation("evolution", jid, { mode: "human" });
  await notifyStaff([{ type: "whatsapp.human", category: "reservations", severity: "warning", title: "Cliente pediu atendimento humano", body: `${name ?? "Cliente"} · ${phone}`, url: `/admin/conversas?c=${encodeURIComponent(jid)}`, dedupeKey: `human:${phone}:${new Date().toISOString().slice(0, 13)}` }], { companyAlert: false });
  await transport({ text: "🙋 Certo! Um atendente vai continuar esta conversa em instantes. Pode escrever sua dúvida aqui." });
}

/**
 * Webhook da Evolution API (evento MESSAGES_UPSERT), ligado pela caixa de Conversas.
 * Locadora pela URL (?org) + token HMAC dela (?token); a instância do corpo precisa ser a da locadora.
 * Grava a conversa; responde sozinho só no modo da conversa: botões (menu numerado) ou IA. Humano = pausado.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface EvoMessage { key?: IncomingKey; pushName?: string | null; message?: unknown; messageTimestamp?: unknown }

export const POST = scoped(async function POST(request: Request) {
  if (!isWhatsAppEnabled()) return Response.json({ error: "disabled" }, { status: 503 });
  const url = new URL(request.url);
  const orgId = url.searchParams.get("org") ?? "";
  if (!verifyEvolutionHook(orgId, request.headers.get("x-evo-secret") ?? url.searchParams.get("token"))) return Response.json({ error: "unauthorized" }, { status: 401 });
  const raw = await request.text();
  if (raw.length > 2_000_000) return Response.json({ error: "payload muito grande" }, { status: 413 });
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
    const jobs: (() => Promise<void>)[] = [];

    for (const m of list) {
      if (!m.key?.remoteJid || !m.key.id) continue;
      const saved = await recordMessage({ provider: "evolution", key: m.key, message: m.message, pushName: m.pushName, timestamp: m.messageTimestamp });
      if (!saved || m.key.fromMe || saved.mode === "human" || !cfg?.customer_bot_enabled) continue;
      // Gestores cadastrados falam com o Copiloto (Whaileys); aqui nunca recebem o menu de cliente.
      const route = routeMessage(m.key, { id: null, lid: null }, cfg.admin_phones, true);
      if (route.to !== "customer") continue;
      const jid = m.key.remoteJid;
      const send = async (text: string) => { await sendText("evolution", jid, text); };
      const { data: s } = await serviceDb().from("customer_bot_sessions").select("data").eq("phone", route.phone).maybeSingle();
      const sessionData = (s?.data as { opts?: unknown; evoPages?: unknown } | null) ?? null;
      const numbered = Array.isArray(sessionData?.opts) ? (sessionData.opts as string[]) : [];
      const ev = parseMessage(m.message, numbered);
      if (ev.kind === "ignored") continue;
      const native = isEvolutionButtonsActive(cfg.evolution_interactive, cfg.evolution_test_phones, saved.phone ?? route.phone);
      if (native && isHumanRequest(ev)) {
        jobs.push(() => handOffToHuman(jid, route.phone, m.pushName ?? null, (card) => send(card.text)));
        continue;
      }
      const moreOffset = native ? parseMoreOffset(ev) : null;
      if (moreOffset !== null) {
        const pages = Array.isArray(sessionData?.evoPages) ? (sessionData.evoPages as CardOption[]) : [];
        if (pages.length > 3) {
          jobs.push(async () => {
            const visible = pageOfButtons(pages, moreOffset);
            await serviceDb()
              .from("customer_bot_sessions")
              .update({ data: { ...(s?.data as Record<string, unknown>), opts: visible.map((o) => o.id) }, expires_at: new Date(Date.now() + 30 * 60_000).toISOString() })
              .eq("phone", route.phone);
            await sendEvolutionCard(jid, { text: "Escolha uma opção:", buttons: pages }, true, moreOffset);
          });
          continue;
        }
      }
      if (saved.mode === "ai" && aiPlan && ev.kind === "text" && !isMenuCommand(ev.text)) {
        jobs.push(() => replyWithAi("evolution", jid, route.phone, cfg.customer_rate_per_hour ?? 30, send));
      } else if (saved.mode === "buttons" || saved.mode === "ai") {
        // Botão/lista nativo só nas conversas de teste com a chave ligada; demais seguem com o menu numerado
        // (o cliente responde "1", "2"...). O toque no botão nativo chega como ação e entra no mesmo fluxo.
        jobs.push(async () => {
          await runCustomerBot(ev, route.phone, cfg, { evolutionHandoff: native, transport: (card) => sendEvolutionCard(jid, card, native).then(() => undefined) });
        });
      }
    }
    if (jobs.length) after(() => runWithOrg({ org }, async () => {
      for (const j of jobs) await j().catch((e) => console.error(`[evolution-inbox:${org.id}]`, (e as Error).message));
    }));
    return Response.json({ received: list.length });
  });
});

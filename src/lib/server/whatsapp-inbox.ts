import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { defaultMode, isDirectJid, isoAt, mergeChats, mergeMessages, phoneOf, textOf, type Chat, type Message, type Mode, type Provider } from "@/lib/whatsapp/inbox";
import { samePhone } from "@/lib/copilot/guard";
import { requireOrg, siteUrl } from "@/lib/server/org-context";
import { serviceDb } from "@/lib/server/push";
import { HttpError } from "@/lib/server/supabase";
import { evo, isWhatsAppEnabled, whatsAppInstance } from "@/lib/server/whatsapp";
import { evolutionInteractive, numberedText, stripNumberedTail, type CardLike } from "@/lib/whatsapp/evolution-cards";

/**
 * Conversas do WhatsApp no painel. Tudo pelo serviceDb() (já filtrado pela locadora do contexto).
 * Histórico lido ao vivo da própria Evolution + o que passou pelo webhook.
 */

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : "");

const toChat = (r: Row): Chat => ({
  id: r.jid as string,
  name: str(r.name),
  phone: (r.phone as string | null) ?? null,
  lastMessage: str(r.last_text),
  lastAt: (r.last_at as string | null) ?? null,
  mode: r.mode as Mode,
  labels: (r.labels as string[] | null) ?? [],
});

export interface Incoming { provider: Provider; key: { remoteJid?: string | null; fromMe?: boolean | null; id?: string | null; senderPn?: string | null; remoteJidAlt?: string | null }; message?: unknown; pushName?: string | null; timestamp?: unknown }

/**
 * Grava a mensagem na conversa (cria a conversa se preciso). Idempotente pelo id da mensagem.
 * Retorna o modo da conversa, ou null quando a mensagem não é de conversa individual ou já foi gravada.
 */
export async function recordMessage(m: Incoming): Promise<{ mode: Mode; phone: string | null } | null> {
  const jid = m.key.remoteJid ?? "";
  const id = m.key.id ?? "";
  if (!isDirectJid(jid) || !/^[A-Za-z0-9._:-]{4,128}$/.test(id)) return null;
  const text = textOf(m.message);
  if (!text) return null;
  const db = serviceDb();
  const fromMe = Boolean(m.key.fromMe);
  const phone = phoneOf(m.key);
  const at = isoAt(m.timestamp);
  const name = !fromMe && m.pushName ? m.pushName.trim().slice(0, 120) : undefined;

  await db.from("whatsapp_conversations").upsert({ provider: m.provider, jid, phone, name: name ?? null, mode: defaultMode(m.provider), last_at: at }, { onConflict: "organization_id,provider,jid", ignoreDuplicates: true });
  const { error } = await db.from("whatsapp_messages").insert({ provider: m.provider, jid, provider_id: id, from_me: fromMe, text, at });
  if (error) return null; // repetida (unique) ou falha: nada de resposta automática em dobro
  await db.from("whatsapp_conversations").update({ last_text: text.slice(0, 500), last_at: at, updated_at: new Date().toISOString(), ...(name ? { name } : {}), ...(phone ? { phone } : {}) }).eq("provider", m.provider).eq("jid", jid);
  const { data } = await db.from("whatsapp_conversations").select("mode").eq("provider", m.provider).eq("jid", jid).maybeSingle();
  return { mode: (data?.mode as Mode) ?? defaultMode(m.provider), phone };
}

/** Modo atual da conversa (sem conversa gravada: padrão do provedor). */
export async function conversationMode(provider: Provider, jid: string): Promise<Mode> {
  const { data } = await serviceDb().from("whatsapp_conversations").select("mode").eq("provider", provider).eq("jid", jid).maybeSingle();
  return (data?.mode as Mode) ?? defaultMode(provider);
}

/* ---------- Evolution: leitura ao vivo ---------- */

const evoInstance = () => encodeURIComponent(whatsAppInstance());

async function evolutionChats(): Promise<Chat[]> {
  const r = await evo(`/chat/findChats/${evoInstance()}`, { method: "POST", body: "{}" }, 20_000);
  if (!r.ok || !Array.isArray(r.json)) throw new Error("Evolution sem lista de conversas.");
  return (r.json as Row[]).flatMap((c) => {
    const jid = str(c.remoteJid);
    if (!isDirectJid(jid)) return [];
    const last = (c.lastMessage ?? {}) as Row;
    const lastAt = last.messageTimestamp ?? c.updatedAt;
    return [{ id: jid, name: str(c.pushName) || str(c.name), phone: phoneOf({ remoteJid: jid }), lastMessage: textOf(last.message), lastAt: lastAt ? isoAt(lastAt) : null, mode: defaultMode("evolution"), labels: [] }];
  });
}

async function evolutionMessages(jid: string): Promise<Message[]> {
  const r = await evo(`/chat/findMessages/${evoInstance()}`, { method: "POST", body: JSON.stringify({ where: { key: { remoteJid: jid } }, page: 1, offset: 100 }) }, 20_000);
  const records = (r.json?.messages?.records ?? (Array.isArray(r.json) ? r.json : null)) as Row[] | null;
  if (!r.ok || !Array.isArray(records)) throw new Error("Evolution sem histórico.");
  return records.flatMap((m) => {
    const key = (m.key ?? {}) as Row;
    const text = textOf(m.message);
    if (key.remoteJid !== jid || !str(key.id) || !text) return [];
    return [{ id: str(key.id), text, fromMe: Boolean(key.fromMe), at: isoAt(m.messageTimestamp) }];
  });
}

/* ---------- Webhook da Evolution: token por locadora ---------- */

const hookSecret = () => process.env.EVOLUTION_WEBHOOK_SECRET || createHmac("sha256", process.env.EVOLUTION_API_KEY ?? "").update("frotaeasy-evolution-webhook").digest("hex");
export const evolutionHookToken = (orgId: string) => createHmac("sha256", hookSecret()).update(orgId).digest("hex");
export function verifyEvolutionHook(orgId: string, token: string | null) {
  if (!process.env.EVOLUTION_API_KEY || !token || !/^[0-9a-f]{64}$/.test(token)) return false;
  return timingSafeEqual(Buffer.from(evolutionHookToken(orgId), "hex"), Buffer.from(token, "hex"));
}
const hookUrl = (orgId: string) => `${siteUrl()}/api/webhooks/evolution?org=${orgId}&token=${evolutionHookToken(orgId)}`;

/**
 * Liga o webhook da instância para o painel receber mensagens em tempo real (respostas automáticas).
 * Nunca sobrescreve um webhook de outro sistema: nesse caso só a leitura ao vivo funciona.
 */
export async function ensureEvolutionWebhook(): Promise<"ours" | "foreign" | "off"> {
  const orgId = requireOrg().org.id;
  const url = hookUrl(orgId);
  // Teste local nunca aponta a instância real para localhost.
  if (!/^https:\/\//.test(url) || /\/\/(localhost|127\.|\[::1\])/.test(url)) return "off";
  const found = await evo(`/webhook/find/${evoInstance()}`).catch(() => null);
  const current = str(found?.json?.url ?? found?.json?.webhook?.url);
  if (current && current.split("?")[0] !== url.split("?")[0]) return "foreign";
  if (current === url && found?.json?.enabled !== false) return "ours";
  const set = await evo(`/webhook/set/${evoInstance()}`, { method: "POST", body: JSON.stringify({ webhook: { enabled: true, url, byEvents: false, base64: false, events: ["MESSAGES_UPSERT"] } }) }).catch(() => null);
  return set?.ok ? "ours" : "off";
}

/* ---------- Leitura para o painel ---------- */

async function managerPhones(): Promise<string[]> {
  const { data, error } = await serviceDb().from("copilot_config").select("admin_phones").maybeSingle();
  if (error) throw new HttpError(503, "Não foi possível verificar as permissões da conversa.");
  return data?.admin_phones ?? [];
}
function customerThread(jid: string, phone: string | null, admins: string[]) {
  const pn = phone ?? phoneOf({ remoteJid: jid });
  return pn ? !admins.some((a) => samePhone(a, pn)) : admins.length === 0;
}
export async function requireCustomerThread(jid: string) {
  const admins = await managerPhones();
  if (!admins.length) return;
  const { data } = await serviceDb().from("whatsapp_conversations").select("phone").eq("provider", "evolution").eq("jid", jid).maybeSingle();
  if (!customerThread(jid, data?.phone ?? null, admins)) throw new HttpError(403, "Conversa reservada à gestão.");
}

async function savedChats(provider: Provider): Promise<Chat[]> {
  const { data } = await serviceDb().from("whatsapp_conversations").select("jid,name,phone,last_text,last_at,mode,labels").eq("provider", provider).order("last_at", { ascending: false, nullsFirst: false }).limit(150);
  return (data ?? []).map(toChat);
}

export async function listChats(provider: Provider): Promise<{ chats: Chat[]; live: boolean }> {
  const saved = await savedChats(provider);
  const admins = await managerPhones();
  const visible = (chats: Chat[]) => chats.filter((c) => customerThread(c.id, c.phone, admins));
  if (!isWhatsAppEnabled()) return { chats: visible(saved), live: false };
  try { return { chats: visible(mergeChats(await evolutionChats(), saved)), live: true }; }
  catch { return { chats: visible(saved), live: false }; }
}

export async function listMessages(provider: Provider, jid: string): Promise<Message[]> {
  const { data } = await serviceDb().from("whatsapp_messages").select("provider_id,text,from_me,at").eq("provider", provider).eq("jid", jid).order("at", { ascending: false }).limit(100);
  const saved: Message[] = (data ?? []).map((r) => ({ id: r.provider_id as string, text: r.text as string, fromMe: Boolean(r.from_me), at: new Date(r.at as string).toISOString() }));
  const live = provider === "evolution" && isWhatsAppEnabled() ? await evolutionMessages(jid).catch(() => []) : [];
  return mergeMessages(saved, live);
}

/* ---------- Ações ---------- */

/** Cria a conversa (contato vindo só da leitura ao vivo) e aplica modo/etiquetas. */
export async function updateConversation(provider: Provider, jid: string, patch: { mode?: Mode; labels?: string[] }) {
  const db = serviceDb();
  await db.from("whatsapp_conversations").upsert({ provider, jid, phone: phoneOf({ remoteJid: jid }), mode: defaultMode(provider) }, { onConflict: "organization_id,provider,jid", ignoreDuplicates: true });
  const { error } = await db.from("whatsapp_conversations").update({ ...patch, updated_at: new Date().toISOString() }).eq("provider", provider).eq("jid", jid);
  if (error) throw new HttpError(409, "Não foi possível atualizar a conversa.");
}

/**
 * Card do autoatendimento / Copiloto pela Evolution:
 * - até 3 botões → `sendButtons`;
 * - 4 a 30 botões → `sendCarousel` (1 mensagem com todos os botões visíveis, sem "Mais opções");
 * - se `sendCarousel` falhar, envia os blocos de até 3 botões via `sendButtons`; se `sendButtons` falhar, texto numerado.
 */
export async function sendEvolutionCard(jid: string, card: CardLike, interactive: boolean, record = true): Promise<"native" | "text"> {
  if (interactive && isWhatsAppEnabled()) {
    const number = jid.endsWith("@s.whatsapp.net") ? jid.split("@")[0] : jid;
    const req = evolutionInteractive(card, number);
    if (req) {
      const r = await evo(`/message/${req.path}/${evoInstance()}`, { method: "POST", body: JSON.stringify(req.body) }, 30_000).catch(() => null);
      const id = str(r?.json?.key?.id);
      if (r?.ok && id) {
        const summary = `${stripNumberedTail(card.text)}\n\n${req.allOptions.map((b) => `[${b.title}]`).join(" ")}`.trim();
        if (record) await recordMessage({ provider: "evolution", key: { remoteJid: jid, fromMe: true, id }, message: { conversation: summary } });
        return "native";
      }
      if (req.path === "sendCarousel" && req.fallbackButtonGroups.length) {
        let allSent = true;
        for (const group of req.fallbackButtonGroups) {
          const sub = evolutionInteractive({ text: group.text, buttons: group.buttons }, number);
          if (!sub) continue;
          const sr = await evo(`/message/sendButtons/${evoInstance()}`, { method: "POST", body: JSON.stringify(sub.body) }, 30_000).catch(() => null);
          const sid = str(sr?.json?.key?.id);
          if (!sr?.ok || !sid) { allSent = false; break; }
          if (record) {
            const sum = `${group.text}\n\n${group.buttons.map((b) => `[${b.title}]`).join(" ")}`.trim();
            await recordMessage({ provider: "evolution", key: { remoteJid: jid, fromMe: true, id: sid }, message: { conversation: sum } });
          }
        }
        if (allSent) return "native";
      }
      console.error(`[evolution-buttons] ${req.path} recusado (HTTP ${r?.status ?? "sem resposta"}); enviando menu numerado.`);
    }
  }
  await sendText("evolution", jid, numberedText(card), record);
  return "text";
}

const MEDIA_MAX = 8 * 1024 * 1024;
const MEDIA_TYPES = /^(audio\/|image\/(jpeg|png)$|application\/pdf$)/;

/**
 * Baixa a mídia (áudio, foto ou PDF, até 8 MB) de uma mensagem recebida, pela Evolution.
 * `inline` = base64 que já veio no webhook (webhookBase64 ligado). Sem mídia válida → undefined
 * (o fluxo avisa o usuário para reenviar); nunca lança.
 */
export async function evolutionMedia(key: { id?: string | null }, message: unknown, inline?: unknown): Promise<{ mimetype: string; data: string } | undefined> {
  const m = (message && typeof message === "object" ? message : {}) as Record<string, { mimetype?: string } | undefined>;
  const inner = (m.documentWithCaptionMessage as { message?: typeof m } | undefined)?.message ?? m;
  const declared = str((inner.audioMessage ?? inner.imageMessage ?? inner.documentMessage)?.mimetype).split(";")[0].trim();
  const ok = (mimetype: string, data: unknown) =>
    typeof data === "string" && data.length > 0 && data.length <= Math.ceil(MEDIA_MAX / 3) * 4 + 4 && MEDIA_TYPES.test(mimetype) ? { mimetype, data } : undefined;
  if (typeof inline === "string" && declared) return ok(declared, inline);
  if (!key.id || !isWhatsAppEnabled()) return undefined;
  const r = await evo(`/chat/getBase64FromMediaMessage/${evoInstance()}`, { method: "POST", body: JSON.stringify({ message: { key: { id: key.id } }, convertToMp4: false }) }, 30_000).catch(() => null);
  if (!r?.ok) return undefined;
  return ok(str(r.json?.mimetype).split(";")[0].trim() || declared, r.json?.base64);
}

/** Envia texto pela Evolution e grava no histórico (`record = false`: conversa do gestor com o Copiloto, fora da caixa de clientes). */
export async function sendText(provider: Provider, jid: string, text: string, record = true): Promise<string> {
  if (!isWhatsAppEnabled()) throw new HttpError(409, "WhatsApp (Evolution) não configurado.");
  const number = jid.endsWith("@s.whatsapp.net") ? jid.split("@")[0] : jid;
  const r = await evo(`/message/sendText/${evoInstance()}`, { method: "POST", body: JSON.stringify({ number, text, linkPreview: false }) }, 30_000);
  if (!r.ok) throw new HttpError(502, "A Evolution não enviou a mensagem. Confira se o WhatsApp está conectado.");
  const id = str(r.json?.key?.id) || `out-${Date.now()}`;
  if (record) await recordMessage({ provider, key: { remoteJid: jid, fromMe: true, id }, message: { conversation: text } });
  return id;
}

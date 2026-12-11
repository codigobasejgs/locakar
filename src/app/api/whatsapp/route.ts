import { HttpError, errorResponse, requireStaff } from "@/lib/server/supabase";
import { evo, isWhatsAppEnabled, sendWhatsApp, whatsAppInstance } from "@/lib/server/whatsapp";
import { brand, scoped } from "@/lib/server/org-context";
import { toWhatsAppNumber } from "@/lib/utils";

/**
 * Conexão do WhatsApp da LOCAKAR (Evolution API), usada em Configurações. Somente equipe.
 * GET  → estado (conectado/aguardando QR) + QR Code quando desconectado.
 * POST → { action: "logout" | "restart" | "test", phone? }.
 * A chave da Evolution nunca sai do servidor.
 */
export const dynamic = "force-dynamic";

const instance = () => whatsAppInstance();
const privateResponse = (data: object) => Response.json(data, { headers: { "Cache-Control": "private, no-store" } });

async function connected() {
  const state = await evo(`/instance/connectionState/${encodeURIComponent(instance())}`);
  if (!state.ok || !state.json?.instance?.state) throw new HttpError(502, "Não foi possível verificar a conexão do WhatsApp.");
  return state.json.instance.state === "open";
}

const qrImage = (data: { base64?: unknown } | null) => typeof data?.base64 === "string" && data.base64.startsWith("data:image/png;base64,") ? data.base64 : undefined;

/** Cria a instância se ainda não existir (primeiro acesso em um servidor novo). */
async function ensureInstance() {
  const found = await evo(`/instance/fetchInstances?instanceName=${encodeURIComponent(instance())}`);
  const list = Array.isArray(found.json) ? found.json : [];
  if (found.ok && list.length) return list[0];
  const created = await evo("/instance/create", {
    method: "POST",
    body: JSON.stringify({ instanceName: instance(), integration: "WHATSAPP-BAILEYS", qrcode: true, groupsIgnore: true }),
  });
  if (!created.ok) throw new HttpError(502, "Não foi possível criar a conexão no servidor do WhatsApp.");
  return created.json.instance;
}

export const GET = scoped(async function GET(request: Request) {
  try {
    await requireStaff("integrations");
    if (!isWhatsAppEnabled()) return privateResponse({ configured: false });
    const info = await ensureInstance();
    const isConnected = await connected();
    // ?check=1: só o estado. Usado enquanto um código de pareamento está na tela (um QR novo invalidaria o código).
    if (!isConnected && new URL(request.url).searchParams.get("check") === "1") return privateResponse({ configured: true, instance: instance(), connected: false });
    if (isConnected) {
      const owner: string | undefined = info?.ownerJid;
      return privateResponse({
        configured: true,
        instance: instance(),
        connected: true,
        number: owner ? owner.split("@")[0] : undefined,
        profileName: info?.profileName ?? undefined,
      });
    }
    // Desconectado: pede um QR novo (expira em ~40s; a tela busca de novo sozinha).
    const qr = await evo(`/instance/connect/${encodeURIComponent(instance())}`);
    return privateResponse({
      configured: true,
      instance: instance(),
      connected: false,
      qr: qrImage(qr.json),
    });
  } catch (e) {
    if ((e as Error).name === "TimeoutError") return Response.json({ error: "Servidor do WhatsApp não respondeu." }, { status: 504 });
    return errorResponse(e);
  }
});

export const POST = scoped(async function POST(request: Request) {
  try {
    const { supabase } = await requireStaff("integrations");
    if (!isWhatsAppEnabled()) throw new HttpError(409, "WhatsApp não configurado no servidor.");
    const body = (await request.json().catch(() => ({}))) as { action?: string; phone?: string };

    if (body.action === "pair") {
      // Código de pareamento: alternativa ao QR (WhatsApp → Dispositivos conectados → Conectar com número de telefone).
      const number = toWhatsAppNumber(body.phone);
      if (!number) throw new HttpError(400, "Informe o celular com DDD do WhatsApp que será conectado.");
      await ensureInstance();
      if (await connected()) throw new HttpError(409, "O WhatsApp já está conectado. Use Trocar número ou Desconectar primeiro.");
      const r = await evo(`/instance/connect/${encodeURIComponent(instance())}?number=${number}`);
      const pairingCode = typeof r.json?.pairingCode === "string" ? r.json.pairingCode.trim() : "";
      if (!r.ok || !pairingCode) throw new HttpError(502, "O servidor do WhatsApp não gerou o código. Tente novamente em instantes.");
      return privateResponse({ ok: true, pairingCode, qr: qrImage(r.json) });
    }
    if (body.action === "logout") {
      const r = await evo(`/instance/logout/${encodeURIComponent(instance())}`, { method: "DELETE" });
      if (!r.ok) throw new HttpError(502, "Não foi possível desconectar o WhatsApp.");
      return privateResponse({ ok: true });
    }
    if (body.action === "restart") {
      const r = await evo(`/instance/restart/${encodeURIComponent(instance())}`, { method: "POST" });
      if (!r.ok) throw new HttpError(502, "Não foi possível reiniciar a sessão do WhatsApp.");
      return privateResponse({ ok: true });
    }
    if (body.action === "test") {
      const result = await sendWhatsApp(supabase, {
        kind: "alert_digest",
        phone: body.phone,
        text: `✅ *Teste de WhatsApp — ${brand().name}*\n\nSe você recebeu esta mensagem, as notificações automáticas estão funcionando.`,
      });
      if (!result.ok) throw new HttpError(422, result.error ?? "Falha no envio.");
      return privateResponse({ ok: true });
    }
    throw new HttpError(400, "Ação inválida.");
  } catch (e) {
    return errorResponse(e);
  }
});

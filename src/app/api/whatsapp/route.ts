import { HttpError, errorResponse, requireStaff } from "@/lib/server/supabase";
import { evo, isWhatsAppEnabled, sendWhatsApp, whatsAppInstance } from "@/lib/server/whatsapp";
import { brand, requireOrg, scoped } from "@/lib/server/org-context";
import { toWhatsAppNumber } from "@/lib/utils";

/**
 * Conexão do WhatsApp da locadora (Evolution API v2), usada em Configurações.
 * GET  → estado (conectado/aguardando) + QR Code e código de pareamento quando desconectado.
 * POST → { action: "pair" | "logout" | "restart" | "test", phone? }.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const instance = () => whatsAppInstance();
const privateResponse = (data: object) => Response.json(data, { headers: { "Cache-Control": "private, no-store" } });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function connectionState(): Promise<"open" | "connecting" | "close"> {
  const state = await evo(`/instance/connectionState/${encodeURIComponent(instance())}`);
  const s = state.json?.instance?.state;
  if (!state.ok || !s) throw new HttpError(502, "Não foi possível verificar a conexão do WhatsApp.");
  return s === "open" ? "open" : s === "connecting" ? "connecting" : "close";
}

const qrImage = (data: { base64?: unknown } | null) =>
  typeof data?.base64 === "string" && data.base64.startsWith("data:image/png;base64,") ? data.base64 : undefined;

function formatPairingCode(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const clean = raw.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  if (clean.length === 8) return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  const trimmed = raw.trim();
  return trimmed.length >= 6 ? trimmed : undefined;
}

/** Cria a instância se ainda não existir (primeiro acesso de uma nova locadora). */
async function ensureInstance(number?: string | null) {
  const found = await evo(`/instance/fetchInstances?instanceName=${encodeURIComponent(instance())}`);
  const list = Array.isArray(found.json) ? found.json : [];
  if (found.ok && list.length) return list[0];
  const created = await evo("/instance/create", {
    method: "POST",
    body: JSON.stringify({
      instanceName: instance(),
      integration: "WHATSAPP-BAILEYS",
      qrcode: true,
      groupsIgnore: true,
      ...(number ? { number } : {}),
    }),
  });
  if (!created.ok) throw new HttpError(502, "Não foi possível criar a conexão no servidor do WhatsApp.");
  return created.json.instance;
}

/**
 * Na Evolution v2.3.7, `GET /instance/connect/<inst>?number=...` só inicia `requestPairingCode` quando o estado é `close`
 * (se estiver em `connecting` de um QR anterior sem número, a Evolution ignora `?number=` e devolve `pairingCode: null`).
 * Além disso, `requestPairingCode` roda 1–3s após o socket abrir, então aguardamos até o código ficar disponível em `qrCode`.
 */
async function connectWithPairing(number: string) {
  let state = await connectionState();
  if (state === "open") throw new HttpError(409, "O WhatsApp já está conectado. Use Reconectar ou Desconectar primeiro.");

  if (state === "connecting") {
    // Se já há um código gerado nesta tentativa, devolve direto; senão fecha o socket sem número para reabrir com `?number=`.
    const current = await evo(`/instance/connect/${encodeURIComponent(instance())}`);
    const existingCode = formatPairingCode(current.json?.pairingCode);
    if (existingCode) return { pairingCode: existingCode, qr: qrImage(current.json) };

    await evo(`/instance/logout/${encodeURIComponent(instance())}`, { method: "DELETE" }).catch(() => null);
    for (let i = 0; i < 6; i++) {
      await wait(500);
      state = await connectionState().catch(() => "close" as const);
      if (state === "close") break;
    }
  }

  let res = await evo(`/instance/connect/${encodeURIComponent(instance())}?number=${number}`, undefined, 25_000);
  let pairingCode = formatPairingCode(res.json?.pairingCode);
  let qr = qrImage(res.json);

  for (let attempt = 0; attempt < 6 && !pairingCode; attempt++) {
    await wait(1100);
    res = await evo(`/instance/connect/${encodeURIComponent(instance())}?number=${number}`, undefined, 15_000);
    pairingCode = formatPairingCode(res.json?.pairingCode) ?? pairingCode;
    qr = qrImage(res.json) ?? qr;
  }
  return { pairingCode, qr };
}

export const GET = scoped(async function GET(request: Request) {
  try {
    await requireStaff("integrations");
    if (!isWhatsAppEnabled()) return privateResponse({ configured: false });
    const org = requireOrg().org;
    const defaultNumber = toWhatsAppNumber(org.whatsapp || org.phone || undefined);
    const info = await ensureInstance(defaultNumber);
    const state = await connectionState();

    // ?check=1: só o estado (não renova o QR para não derrubar um código de pareamento aberto na tela).
    if (state !== "open" && new URL(request.url).searchParams.get("check") === "1") {
      return privateResponse({ configured: true, instance: instance(), connected: false });
    }
    if (state === "open") {
      const owner: string | undefined = info?.ownerJid;
      return privateResponse({
        configured: true,
        instance: instance(),
        connected: true,
        number: owner ? owner.split("@")[0] : undefined,
        profileName: info?.profileName ?? undefined,
      });
    }

    // Desconectado: se a instância está fechada e há telefone da locadora, já abre gerando QR Code + código juntos.
    const url = defaultNumber && state === "close"
      ? `/instance/connect/${encodeURIComponent(instance())}?number=${defaultNumber}`
      : `/instance/connect/${encodeURIComponent(instance())}`;
    let qrRes = await evo(url, undefined, 25_000);
    let pairingCode = formatPairingCode(qrRes.json?.pairingCode);
    let qr = qrImage(qrRes.json);
    if (defaultNumber && state === "close" && !pairingCode) {
      await wait(1400);
      qrRes = await evo(`/instance/connect/${encodeURIComponent(instance())}`, undefined, 15_000);
      pairingCode = formatPairingCode(qrRes.json?.pairingCode) ?? pairingCode;
      qr = qrImage(qrRes.json) ?? qr;
    }

    return privateResponse({
      configured: true,
      instance: instance(),
      connected: false,
      qr,
      ...(pairingCode ? { pairingCode } : {}),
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
      const number = toWhatsAppNumber(body.phone);
      if (!number) throw new HttpError(400, "Informe o celular com DDD do WhatsApp que será conectado.");
      await ensureInstance(number);
      const { pairingCode, qr } = await connectWithPairing(number);
      if (!pairingCode) throw new HttpError(502, "O WhatsApp demorou para emitir o código. Clique em Gerar código novamente.");
      return privateResponse({ ok: true, pairingCode, qr });
    }
    if (body.action === "logout") {
      const state = await connectionState();
      if (state !== "close") {
        const r = await evo(`/instance/logout/${encodeURIComponent(instance())}`, { method: "DELETE" });
        if (!r.ok) throw new HttpError(502, "Não foi possível desconectar o WhatsApp.");
      }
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

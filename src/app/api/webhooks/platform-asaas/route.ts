import { createHash, timingSafeEqual } from "node:crypto";
import { parseInvoiceReference, platformAsaasConfig } from "@/lib/platform-billing";
import { reconcileAsaasInvoice } from "@/lib/server/platform-billing";
import { parseEvent } from "@/lib/server/asaas-webhook";

/**
 * Webhook do Asaas da PLATAFORMA (mensalidades Frota Easy). Separado do webhook das locadoras.
 * 1. autentica pelo header asaas-access-token = PLATFORM_ASAAS_WEBHOOK_TOKEN (comparação em tempo constante);
 * 2. só trata cobranças com externalReference frotaeasy-inv:<fatura>; o resto é ignorado com 200;
 * 3. baixa só depois de consultar a cobrança no Asaas (reconcileAsaasInvoice). Baixa é atômica: reenvio não duplica.
 * Erro ao confirmar responde 500 para o Asaas reenviar o evento.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const digest = (s: string) => createHash("sha256").update(s).digest();

export async function POST(request: Request) {
  const cfg = platformAsaasConfig(process.env);
  const token = request.headers.get("asaas-access-token") ?? "";
  if (!cfg?.webhookToken || !timingSafeEqual(digest(token), digest(cfg.webhookToken))) return Response.json({ error: "unauthorized" }, { status: 401 });

  const text = await request.text();
  if (text.length > 512_000) return Response.json({ error: "payload muito grande" }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json({ error: "payload inválido" }, { status: 400 });
  }
  const ev = parseEvent(body);
  if (!ev) return Response.json({ error: "payload inválido" }, { status: 400 });
  const invoiceId = ev.event.startsWith("PAYMENT_") && ev.payment ? parseInvoiceReference(ev.payment.externalReference) : null;
  if (!invoiceId || !ev.payment) return Response.json({ received: true, ignored: true });

  try {
    const decision = await reconcileAsaasInvoice(invoiceId, ev.payment);
    return Response.json({ received: true, decision });
  } catch (e) {
    console.error("[mensalidade] webhook Asaas:", (e as Error).message);
    return Response.json({ error: "falha ao confirmar" }, { status: 500 });
  }
}

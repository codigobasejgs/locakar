/**
 * Assinatura das locadoras (Frota Easy → locadora). Puro: referências e regras usadas no servidor e nos testes.
 * Fatura = um ciclo de 30 dias do plano, no preço que a locadora contratou (ver resolvePrice), sempre calculado no servidor.
 */
import { keyEnvironment, type AsaasEnvironment } from "./asaas";
import { planPrice, type PlanRow } from "./plans";

/**
 * Conta Asaas da PLATAFORMA (recebe as mensalidades). Separada do Asaas de cada locadora, que recebe as locações.
 * Lida só de variáveis de ambiente do servidor; o ambiente vem do prefixo oficial da chave ($aact_prod_ / $aact_hmlg_).
 */
export function platformAsaasConfig(env: Record<string, string | undefined>): { environment: AsaasEnvironment; key: string; webhookToken: string | null } | null {
  const key = env.PLATFORM_ASAAS_API_KEY?.trim() ?? "";
  const environment = key && !/\s/.test(key) ? keyEnvironment(key) : null;
  if (!environment) return null;
  const token = env.PLATFORM_ASAAS_WEBHOOK_TOKEN?.trim() ?? "";
  return { environment, key, webhookToken: token.length >= 32 && token.length <= 255 ? token : null };
}

export const INVOICE_REF = "frotaeasy-inv:";
export const invoiceReference = (id: string) => `${INVOICE_REF}${id}`;
export function parseInvoiceReference(ref: unknown): string | null {
  const m = typeof ref === "string" ? /^frotaeasy-inv:([0-9a-f-]{36})$/i.exec(ref) : null;
  return m ? m[1] : null;
}

/** Valor do mês do plano (centavos). Planos sem preço (teste grátis) não são cobráveis. */
export function invoiceAmount(plan: Pick<PlanRow, "price_cents" | "promo_price_cents" | "promo_active" | "promo_ends_at">, now = Date.now()) {
  if (plan.price_cents == null) return null;
  const { cents } = planPrice(plan, now);
  return cents >= 100 ? cents : null;
}

/** Faixa de aviso no painel: dias até vencer (negativo = vencida). null = sem período pago. */
export function daysToRenew(periodEnd: string | null, now = Date.now()) {
  return periodEnd ? Math.ceil((Date.parse(periodEnd) - now) / 86_400_000) : null;
}

/* ---------- Preço contratado ---------- */

export interface SubscriptionTerms {
  id: string;
  version: number;
  plan_id: string;
  price_cents: number;
  list_price_cents: number | null;
  kind: "list" | "promo" | "custom";
  guarantee: "none" | "while_active" | "review";
  accepted_at: string;
  status?: "active" | "superseded";
}
export interface SignupOffer {
  at: string;
  derived?: boolean;
  plans?: Record<string, { price: number | null; promo: number | null; ends: string | null; guarantee: string }>;
}
type PricedPlan = Pick<PlanRow, "id" | "price_cents" | "promo_price_cents" | "promo_active" | "promo_ends_at" | "promo_label" | "promo_guarantee">;

export type PriceReason = "contracted" | "contracted_review" | "promo" | "list";
export type PriceResolution =
  | { status: "ok"; cents: number; reason: PriceReason; listCents: number | null; kind: "list" | "promo" | "custom"; guarantee: "none" | "while_active" | "review"; validUntil: string | null; termsId: string | null; text: string }
  | { status: "review"; reason: "signup_offer" | "returned_plan" | "reactivated"; text: string };

const reais = (cents: number) => (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

/**
 * Preço do próximo ciclo. Ordem: condição contratada com garantia → oferta vigente agora → preço de tabela.
 * Dúvida contratual nunca vira reajuste: ou mantém o valor pago (contracted_review) ou para e pede decisão (review).
 */
export function resolvePrice(p: { plan: PricedPlan; terms: SubscriptionTerms[]; signupOffer?: SignupOffer | null; orgStatus?: string; now?: number }): PriceResolution | null {
  const now = p.now ?? Date.now();
  const amount = invoiceAmount(p.plan, now);
  if (amount == null) return null;
  const active = p.terms.find((t) => (t.status ?? "active") === "active") ?? null;
  const list = p.plan.price_cents;
  const current = planPrice(p.plan, now);
  const offer = (): PriceResolution => ({
    status: "ok", cents: amount, reason: current.promo ? "promo" : "list", listCents: list, kind: current.promo ? "promo" : "list",
    guarantee: current.promo ? (p.plan.promo_guarantee ?? "none") : "none", validUntil: current.promo ? (p.plan.promo_ends_at ?? null) : null, termsId: null,
    text: current.promo ? `Oferta vigente. Preço de tabela: ${reais(list ?? amount)}.` : "Preço de tabela do plano.",
  });

  if (active && active.plan_id === p.plan.id && active.guarantee !== "none") {
    // Oferta atual melhor que a contratada: vale a melhor.
    if (amount < active.price_cents) return offer();
    if (p.orgStatus === "cancelled") return { status: "review", reason: "reactivated", text: "A assinatura foi cancelada. Confirmamos o preço antes de gerar a cobrança." };
    const promised = active.guarantee === "while_active";
    return {
      status: "ok", cents: active.price_cents, reason: promised ? "contracted" : "contracted_review", listCents: active.list_price_cents ?? list, kind: active.kind, guarantee: active.guarantee, validUntil: null, termsId: active.id,
      text: promised ? "Preço mantido enquanto a assinatura estiver ativa." : "Preço mantido enquanto a condição da sua adesão é conferida.",
    };
  }
  if (current.promo) return offer();
  // Voltou a um plano em que já teve preço garantido.
  if (p.terms.some((t) => t.status === "superseded" && t.plan_id === p.plan.id && t.guarantee !== "none" && t.price_cents < amount)) {
    return { status: "review", reason: "returned_plan", text: "Você já teve um preço mantido neste plano. Confirmamos a condição antes de gerar a cobrança." };
  }
  // Cadastro durante a promoção, sem nenhum aceite registrado.
  const seen = p.signupOffer?.plans?.[p.plan.id];
  if (!p.terms.length && seen && seen.promo != null && seen.promo < amount && seen.guarantee !== "none" && seen.ends && Date.parse(seen.ends) <= now) {
    return { status: "review", reason: "signup_offer", text: `Seu teste começou quando o plano custava ${reais(seen.promo)}. Confirmamos o preço antes de gerar a cobrança. Seu acesso continua.` };
  }
  return offer();
}

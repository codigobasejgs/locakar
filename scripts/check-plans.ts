// Planos Frota Easy: preço exibido (promoção liga/desliga) e recursos liberados por plano.
import assert from "node:assert/strict";
import { daysToRenew, invoiceAmount, invoiceReference, parseInvoiceReference, platformAsaasConfig } from "../src/lib/platform-billing";

// ---------- Asaas da plataforma (mensalidade): só variáveis de ambiente; chaves fictícias ----------
assert.equal(platformAsaasConfig({}), null, "sem chave: mensalidade indisponível");
assert.equal(platformAsaasConfig({ PLATFORM_ASAAS_API_KEY: "chave-sem-prefixo-oficial-123456" }), null, "prefixo desconhecido recusado");
assert.equal(platformAsaasConfig({ PLATFORM_ASAAS_API_KEY: "$aact_hmlg_ficticia 123" }), null, "chave com espaço recusada");
assert.deepEqual(platformAsaasConfig({ PLATFORM_ASAAS_API_KEY: " $aact_hmlg_ficticia_000 ", PLATFORM_ASAAS_WEBHOOK_TOKEN: "t".repeat(40) }), { environment: "sandbox", key: "$aact_hmlg_ficticia_000", webhookToken: "t".repeat(40) });
assert.equal(platformAsaasConfig({ PLATFORM_ASAAS_API_KEY: "$aact_prod_ficticia_000" })?.environment, "production", "ambiente pelo prefixo");
assert.equal(platformAsaasConfig({ PLATFORM_ASAAS_API_KEY: "$aact_prod_ficticia_000", PLATFORM_ASAAS_WEBHOOK_TOKEN: "curto" })?.webhookToken, null, "token de webhook curto não autentica");
import { DEFAULT_PLANS, PLAN_FEATURES, planHasFeature, planPrice, promoDeadline, sellable } from "../src/lib/plans";

const plan = (id: string) => DEFAULT_PLANS.find((p) => p.id === id)!;

// ---------- Preço ----------
assert.deepEqual(planPrice(plan("profissional")), { cents: 7990, fromCents: 9990, promo: true }, "Profissional: De 99,90 por 79,90");
assert.deepEqual(planPrice(plan("completo")), { cents: 7990, fromCents: 10990, promo: true }, "Completo: De 109,90 por 79,90");
assert.deepEqual(planPrice(plan("essencial")), { cents: 7990, fromCents: null, promo: false }, "Essencial: 79,90 sem riscado");
assert.deepEqual(planPrice({ ...plan("completo"), promo_active: false }), { cents: 10990, fromCents: null, promo: false }, "promoção desligada volta ao preço de tabela");
assert.deepEqual(planPrice({ price_cents: 11990, promo_price_cents: 7990, promo_active: true }), { cents: 7990, fromCents: 11990, promo: true }, "reajuste de tabela mantém a promoção");
assert.equal(planPrice({ price_cents: 7990, promo_price_cents: 9990, promo_active: true }).promo, false, "promo maior que a tabela não vira De/Por");
assert.equal(planPrice({ price_cents: 7990, promo_price_cents: null, promo_active: true }).cents, 7990, "promo sem valor usa tabela");
assert.deepEqual(sellable(DEFAULT_PLANS).map((p) => p.id), ["essencial", "profissional", "completo"], "vitrine na ordem");
assert.deepEqual(sellable([...DEFAULT_PLANS, { ...plan("essencial"), id: "trial", price_cents: null, sort: 0 }]).map((p) => p.id).includes("trial"), false, "teste grátis fora da vitrine");

// Prazo: antes do fim vale a promoção; depois volta sozinho ao preço de tabela; o cronômetro some.
const before = Date.parse("2026-12-31T12:00:00-03:00"), after = Date.parse("2027-01-01T00:00:01-03:00");
assert.equal(planPrice(plan("completo"), before).promo, true);
assert.deepEqual(planPrice(plan("completo"), after), { cents: 10990, fromCents: null, promo: false }, "prazo vencido = preço de tabela");
assert.equal(promoDeadline(DEFAULT_PLANS, before), new Date("2026-12-31T23:59:59-03:00").toISOString(), "cronômetro usa o prazo real");
assert.equal(promoDeadline(DEFAULT_PLANS, after), null, "oferta acabou: sem cronômetro");
assert.equal(promoDeadline([{ ...plan("completo"), promo_ends_at: null }], before), null, "promoção sem prazo não mostra cronômetro");

// ---------- Recursos ----------
const on = (id: string) => PLAN_FEATURES.filter((f) => planHasFeature(plan(id).entitlements, f));
assert.deepEqual(on("essencial"), [], "Essencial: sem IA, sem check-in, sem botões, sem rastreamento");
assert.deepEqual(on("profissional").sort(), ["periodic_checkin", "smart_contracts", "whatsapp_buttons"], "Profissional");
assert.deepEqual(on("completo").sort(), [...PLAN_FEATURES].sort(), "Completo: tudo");
assert.equal(planHasFeature(plan("profissional").entitlements, "ai_copilot"), false, "Profissional sem IA multimodal");

// Locadoras antigas sem features no plano (ou sem assinatura) não perdem nada.
assert.equal(planHasFeature(null, "ai_copilot"), true);
assert.equal(planHasFeature({ modules: {} }, "tracking_selsyn"), true);
assert.equal(planHasFeature({ features: { ai_copilot: false } }, "periodic_checkin"), true, "só false explícito bloqueia");

// ---------- Fatura da assinatura ----------
assert.equal(invoiceAmount(plan("completo"), before), 7990, "fatura no preço promocional");
assert.equal(invoiceAmount(plan("completo"), after), 10990, "após o prazo, fatura no preço de tabela");
assert.equal(invoiceAmount({ ...plan("essencial"), price_cents: null }), null, "plano sem preço não é cobrável");
const ref = invoiceReference("6f1c1f3e-2b7a-4c1d-9e8f-0a1b2c3d4e5f");
assert.equal(parseInvoiceReference(ref), "6f1c1f3e-2b7a-4c1d-9e8f-0a1b2c3d4e5f");
assert.equal(parseInvoiceReference("locakar-tx:6f1c1f3e-2b7a-4c1d-9e8f-0a1b2c3d4e5f"), null, "parcela de locação não vira fatura");
assert.equal(daysToRenew("2026-12-01T00:00:00Z", Date.parse("2026-11-29T00:00:00Z")), 2);

console.log("✓ plans ok");

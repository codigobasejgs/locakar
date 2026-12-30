// Item 02: preço contratado e renovação. Relógio controlado; valores são fixtures (Completo 79,90 / 109,90).
import assert from "node:assert/strict";
import { DEFAULT_PLANS } from "../src/lib/plans";
import { resolvePrice, type SignupOffer, type SubscriptionTerms } from "../src/lib/platform-billing";

const completo = DEFAULT_PLANS.find((p) => p.id === "completo")!;
const profissional = DEFAULT_PLANS.find((p) => p.id === "profissional")!;
const at = (iso: string) => Date.parse(iso);
const LIMIT = at("2026-12-31T23:59:59-03:00");
const BEFORE = LIMIT - 5000, AFTER = LIMIT + 5000, NEW_YEAR = at("2027-01-01T12:00:00-03:00"), LATER = at("2028-02-29T10:00:00-03:00");
const terms = (o: Partial<SubscriptionTerms> = {}): SubscriptionTerms => ({ id: "t1", version: 1, plan_id: "completo", price_cents: 7990, list_price_cents: 10990, kind: "promo", guarantee: "while_active", accepted_at: "2026-11-20T12:00:00Z", status: "active", ...o });
const offer: SignupOffer = { at: "2026-12-20T12:00:00Z", plans: { completo: { price: 10990, promo: 7990, ends: "2026-12-31T23:59:59-03:00", guarantee: "while_active" } } };
const cents = (r: ReturnType<typeof resolvePrice>) => (r?.status === "ok" ? r.cents : r?.status);
const price = (now: number, o: { t?: SubscriptionTerms[]; plan?: typeof completo; signup?: SignupOffer | null; org?: string } = {}) => resolvePrice({ plan: o.plan ?? completo, terms: o.t ?? [], signupOffer: o.signup, orgStatus: o.org, now });

// Novo cliente: promoção até o limite, tabela depois.
assert.deepEqual([BEFORE, LIMIT, AFTER, NEW_YEAR].map((n) => cents(price(n))), [7990, 10990, 10990, 10990]);
// Cliente com garantia: o mesmo valor em qualquer data, inclusive em ano bissexto e com a organização vencida ou suspensa.
for (const n of [BEFORE, LIMIT, AFTER, NEW_YEAR, LATER]) for (const org of ["active", "past_due", "suspended"]) assert.equal(cents(price(n, { t: [terms()], org })), 7990);
const kept = price(NEW_YEAR, { t: [terms()] });
assert.ok(kept?.status === "ok" && kept.reason === "contracted" && kept.termsId === "t1" && /enquanto a assinatura estiver ativa/.test(kept.text));
// Reajuste da tabela não alcança quem tem garantia; oferta nova melhor é repassada.
assert.equal(cents(price(NEW_YEAR, { t: [terms()], plan: { ...completo, price_cents: 14990 } })), 7990);
assert.equal(cents(price(BEFORE, { t: [terms()], plan: { ...completo, promo_price_cents: 5990 } })), 5990);
// Plano sem garantia: depois da promoção segue a tabela. Garantia ambígua: mantém o que pagava, sem reajuste automático.
assert.equal(cents(price(NEW_YEAR, { t: [terms({ guarantee: "none" })] })), 10990);
const doubt = price(NEW_YEAR, { t: [terms({ plan_id: "profissional", guarantee: "review" })], plan: profissional });
assert.ok(doubt?.status === "ok" && doubt.cents === 7990 && doubt.reason === "contracted_review");
// Casos que pedem decisão: nunca viram cobrança de valor maior.
assert.equal(cents(price(NEW_YEAR, { signup: offer })), "review", "teste iniciado na promoção, sem aceite");
assert.equal(cents(price(BEFORE, { signup: offer })), 7990, "ainda na promoção: pode contratar");
assert.equal(cents(price(NEW_YEAR, { t: [terms()], org: "cancelled" })), "review", "reativação após cancelamento");
assert.equal(cents(price(NEW_YEAR, { t: [terms({ status: "superseded" }), terms({ id: "t2", version: 2, plan_id: "profissional", guarantee: "none" })] })), "review", "voltou ao plano em que tinha garantia");
assert.equal(cents(price(NEW_YEAR, { t: [terms()], plan: profissional })), 9990, "outro plano: condição do outro plano");
assert.equal(resolvePrice({ plan: { ...completo, price_cents: null }, terms: [] }), null, "plano sem preço não é cobrável");
console.log("✓ subscription-price: limite da promoção, garantia, tabela, revisão, reativação e troca de plano");

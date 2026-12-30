import "server-only";
import { customerPayload, stateFromSnapshot, type PaymentSnapshot } from "@/lib/asaas";
import { decideCheckout } from "@/lib/infinitepay";
import { invoiceReference, platformAsaasConfig, resolvePrice, type PriceResolution, type SignupOffer, type SubscriptionTerms } from "@/lib/platform-billing";
import { PLATFORM } from "@/lib/platform";
import type { PlanRow } from "@/lib/plans";
import { asaasFetch } from "./asaas";
import { paymentCheck } from "./infinitepay";
import { globalDb, loadOrg } from "./org-context";
import { HttpError } from "./supabase";

/**
 * Cobrança da mensalidade Frota Easy, recebida SOMENTE pelo Asaas da plataforma (PLATFORM_ASAAS_API_KEY).
 * Não usa o Asaas nem a InfinitePay de nenhuma locadora: esses recebem só as locações.
 * Valor sempre calculado aqui, pela condição contratada (resolvePrice). Baixa só após consultar o Asaas.
 */

/** Credencial da plataforma; erro claro se não configurada. A chave nunca sai do servidor. */
function platformAsaas() {
  const cfg = platformAsaasConfig(process.env);
  if (!cfg) throw new HttpError(503, "Recebimento da mensalidade não configurado. Fale com o suporte.");
  return cfg;
}

/** Meios de pagamento da mensalidade disponíveis agora: só Asaas da plataforma. */
export async function billingProviders(): Promise<{ infinitepay: boolean; asaas: boolean }> {
  return { infinitepay: false, asaas: platformAsaasConfig(process.env) != null };
}

export const PLAN_COLS = "id,name,price_cents,promo_price_cents,promo_active,promo_label,promo_ends_at,promo_guarantee,highlight,sort,entitlements";

/** Condição contratada (todas as versões) e oferta do cadastro: base do preço de cada plano. */
export async function subscriptionPricing(orgId: string, orgStatus: string | undefined) {
  const g = globalDb();
  const [terms, sub] = await Promise.all([
    g.from("subscription_terms").select("id,version,plan_id,price_cents,list_price_cents,kind,guarantee,accepted_at,status").eq("organization_id", orgId).order("version", { ascending: false }),
    g.from("subscriptions").select("signup_offer").eq("organization_id", orgId).maybeSingle(),
  ]);
  // Sem conseguir ler a condição contratada não se cobra: preço de tabela por engano seria reajuste indevido.
  if (terms.error || sub.error) throw new HttpError(503, "Não foi possível confirmar o seu preço agora. Tente de novo em instantes.");
  const list = (terms.data ?? []) as SubscriptionTerms[];
  return { terms: list, price: (plan: PlanRow): PriceResolution | null => resolvePrice({ plan, terms: list, signupOffer: sub.data?.signup_offer as SignupOffer | null, orgStatus }) };
}

async function planOf(planId: string): Promise<PlanRow> {
  const { data } = await globalDb().from("plans").select(`${PLAN_COLS},active`).eq("id", planId).maybeSingle();
  if (!data || data.active === false) throw new HttpError(404, "Plano indisponível.");
  return data as PlanRow;
}

/** Cria (ou reaproveita) a fatura do mês do plano no Asaas da plataforma e devolve o link de pagamento. */
export async function createPlanInvoice(p: { orgId: string; planId: string; userId: string }) {
  const g = globalDb();
  const { environment: env, key } = platformAsaas();
  const [plan, org] = await Promise.all([planOf(p.planId), loadOrg(p.orgId)]);
  if (!org) throw new HttpError(404, "Locadora não encontrada.");
  if (org.status === "cancelled") throw new HttpError(409, "Locadora cancelada. Fale com o suporte.");
  const price = (await subscriptionPricing(org.id, org.status)).price(plan);
  if (!price) throw new HttpError(422, "Este plano não é cobrável.");
  if (price.status === "review") throw new HttpError(409, price.text);
  const amount = price.cents;

  // CNPJ/CPF é obrigatório no Asaas: falha antes de registrar fatura.
  let customerBody: Record<string, unknown>;
  try {
    customerBody = customerPayload({ id: org.id, name: org.legal_name || org.name, cpf: org.document, email: org.email, phone: org.whatsapp || org.phone, cep: org.cep }, true);
  } catch {
    throw new HttpError(422, "Cadastre o CNPJ/CPF e o nome da locadora em Configurações → Empresa antes de pagar.");
  }

  const { data: cycleKey, error: cycleError } = await g.rpc("subscription_cycle_key", { p_org: org.id });
  if (cycleError || !cycleKey) throw new HttpError(503, "Não foi possível abrir a fatura agora. Tente de novo em instantes.");

  // Um pagamento em aberto por ciclo: a mesma escolha reaproveita o link; outra escolha encerra a anterior antes.
  const { data: open } = await g.from("platform_invoices").select("id,plan_id,amount_cents,checkout_url,provider,provider_payment_id,created_at")
    .eq("organization_id", org.id).eq("cycle_key", cycleKey).eq("status", "pending").maybeSingle();
  if (open) {
    if (open.plan_id === plan.id && open.amount_cents === amount && open.checkout_url) return { id: open.id as string, url: open.checkout_url as string, amountCents: amount };
    // Outra aba ainda está gerando esta cobrança: não derruba a tentativa em andamento.
    if (!open.checkout_url && Date.now() - Date.parse(open.created_at as string) < 60_000) throw new HttpError(409, "Já existe um pagamento sendo gerado. Aguarde alguns segundos e atualize a página.");
    if (open.provider === "asaas" && open.provider_payment_id) {
      const live = await asaasFetch<PaymentSnapshot>(env, key, "GET", `/payments/${encodeURIComponent(open.provider_payment_id as string)}`);
      if (stateFromSnapshot(live) === "paid") throw new HttpError(409, "Seu pagamento anterior já foi recebido e está sendo confirmado. Atualize a página em instantes.");
      if (!live.deleted) await asaasFetch(env, key, "DELETE", `/payments/${encodeURIComponent(open.provider_payment_id as string)}`);
    }
    await g.from("platform_invoices").update({ status: "cancelled", last_error: "Substituída por outra escolha de plano." }).eq("id", open.id).eq("status", "pending");
  }

  const { data: inv, error } = await g
    .from("platform_invoices")
    .insert({
      organization_id: org.id, plan_id: plan.id, amount_cents: amount, provider: "asaas", created_by: p.userId, cycle_key: cycleKey, terms_id: price.termsId,
      // Retrato imutável: o que a locadora viu e aceitou ao gerar esta fatura.
      price_snapshot: { cents: amount, currency: "BRL", cycle: "30_days", kind: price.kind, guarantee: price.guarantee, reason: price.reason, listCents: price.listCents, planName: plan.name, offerEndsAt: price.validUntil, text: price.text },
    })
    .select("id")
    .single();
  if (error?.code === "23505") throw new HttpError(409, "Já existe um pagamento em aberto para este período. Atualize a página para usar o mesmo link.");
  if (error || !inv) throw new HttpError(500, "Não foi possível registrar a fatura.");
  const description = `${PLATFORM.name} · Plano ${plan.name} · 30 dias · ${org.name}`;

  try {
    // Cliente Asaas = a locadora. Busca por documento antes de criar (sem duplicar cliente).
    const found = await asaasFetch<{ data?: { id: string; deleted?: boolean }[] }>(env, key, "GET", `/customers?cpfCnpj=${customerBody.cpfCnpj}&limit=10`);
    const customer = found.data?.find((c) => !c.deleted)?.id ?? (await asaasFetch<{ id: string }>(env, key, "POST", "/customers", customerBody)).id;
    const due = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const pay = await asaasFetch<{ id: string; invoiceUrl?: string }>(env, key, "POST", "/payments", {
      customer,
      billingType: "UNDEFINED", // a locadora escolhe Pix, boleto ou cartão na fatura do Asaas
      value: amount / 100,
      dueDate: due,
      description,
      externalReference: invoiceReference(inv.id),
    });
    if (!pay.invoiceUrl) throw new HttpError(502, "O Asaas não devolveu o link da fatura.");
    await g.from("platform_invoices").update({ checkout_url: pay.invoiceUrl, provider_payment_id: pay.id }).eq("id", inv.id);
    return { id: inv.id as string, url: pay.invoiceUrl, amountCents: amount };
  } catch (e) {
    const message = (e as Error).message;
    await g.from("platform_invoices").update({ status: "failed", last_error: message.slice(0, 300) }).eq("id", inv.id);
    throw e instanceof HttpError ? e : new HttpError(502, message);
  }
}

/** Baixa atômica + período +30 dias. Retorna o novo fim do período (null = já estava paga). */
async function settle(id: string) {
  const { data, error } = await globalDb().rpc("platform_invoice_paid", { p_id: id });
  if (error) throw new Error(`Baixa da fatura: ${error.message}`);
  return (data as string | null) ?? null;
}

/** InfinitePay: confirma só depois do payment_check (servidor → InfinitePay). */
export async function reconcileInfinitePayInvoice(input: { id: string; transactionNsu: string; slug: string }) {
  const g = globalDb();
  const { data: inv } = await g.from("platform_invoices").select("id,status,amount_cents,handle,provider").eq("id", input.id).maybeSingle();
  if (!inv || inv.provider !== "infinitepay") return "unknown" as const;
  if (inv.status === "paid") return "already" as const;
  if (!inv.handle || !input.transactionNsu || !input.slug) return "pending" as const;
  const check = await paymentCheck({ handle: inv.handle, order_nsu: inv.id, transaction_nsu: input.transactionNsu, slug: input.slug });
  const decision = decideCheckout({ status: inv.status === "pending" ? "link_created" : "failed", amount_cents: inv.amount_cents }, check);
  if (decision === "paid") {
    await g.from("platform_invoices").update({ transaction_nsu: input.transactionNsu, invoice_slug: input.slug }).eq("id", inv.id);
    return (await settle(inv.id)) ? ("paid" as const) : ("already" as const);
  }
  if (decision === "mismatch") await g.from("platform_invoices").update({ last_error: `Valor pago ${check.amount} menor que ${inv.amount_cents}.` }).eq("id", inv.id);
  return decision;
}

/** Asaas: evento de cobrança da assinatura (externalReference frotaeasy-inv:). Consulta a cobrança antes de baixar. */
export async function reconcileAsaasInvoice(invoiceId: string, snapshot: PaymentSnapshot) {
  const g = globalDb();
  const { data: inv } = await g.from("platform_invoices").select("id,status,amount_cents,provider_payment_id").eq("id", invoiceId).eq("provider", "asaas").maybeSingle();
  if (!inv) return "unknown" as const;
  if (inv.status === "paid") return "already" as const;
  // Fatura substituída (cancelled) também é consultada: se o cliente pagou o link antigo, o dinheiro vira exceção conciliável.
  // Só a cobrança registrada nesta fatura; payment id diferente do webhook não baixa nada.
  if (!inv.provider_payment_id || inv.provider_payment_id !== snapshot.id) return "unknown" as const;
  const { environment, key } = platformAsaas();
  const live = await asaasFetch<PaymentSnapshot>(environment, key, "GET", `/payments/${encodeURIComponent(inv.provider_payment_id)}`);
  if (stateFromSnapshot(live) !== "paid") return "pending" as const;
  if (Math.round((live.value ?? 0) * 100) < inv.amount_cents) {
    await g.from("platform_invoices").update({ last_error: "Valor pago menor que o da fatura." }).eq("id", inv.id);
    return "mismatch" as const;
  }
  return (await settle(inv.id)) ? ("paid" as const) : ("already" as const);
}

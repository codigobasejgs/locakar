"use client";

import { CheckCircle2, CreditCard, ExternalLink, Loader2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/admin/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useOrganization } from "@/hooks/use-organization";
import { daysToRenew, type PriceResolution, type SubscriptionTerms } from "@/lib/platform-billing";
import { brl, type PlanRow } from "@/lib/plans";
import { can } from "@/lib/permissions";
import { PLATFORM } from "@/lib/platform";
import { formatDate } from "@/lib/utils";
import { isSupabaseEnabled } from "@/lib/supabase/env";

interface Invoice { id: string; plan_id: string; amount_cents: number; provider: "infinitepay" | "asaas"; status: string; checkout_url: string | null; paid_at: string | null; period_end: string | null; created_at: string; exception?: string | null; price_snapshot?: { text?: string } | null }
interface Data {
  subscription: { plan_id: string; trial_ends_at: string | null; current_period_end: string | null } | null;
  plans: PlanRow[];
  terms: SubscriptionTerms | null;
  prices: Record<string, PriceResolution | null>;
  invoices: Invoice[];
  providers: { infinitepay: boolean; asaas: boolean };
}

const PROVIDER = { infinitepay: "InfinitePay · Pix ou cartão", asaas: "Asaas · Pix, boleto ou cartão" } as const;
const INV_STATUS: Record<string, { label: string; tone: "success" | "warning" | "danger" | "neutral" }> = {
  pending: { label: "Aguardando pagamento", tone: "warning" },
  paid: { label: "Paga", tone: "success" },
  failed: { label: "Falhou", tone: "danger" },
  cancelled: { label: "Cancelada", tone: "neutral" },
};

const offer = (cents: number, listCents: number): PriceResolution => ({ status: "ok", cents, listCents, reason: "promo", kind: "promo", guarantee: "while_active", validUntil: null, termsId: null, text: "Exemplo de condição contratada: o preço continua o mesmo enquanto a assinatura estiver ativa." });
const SAMPLE: Data = {
  subscription: { plan_id: "completo", trial_ends_at: null, current_period_end: "2027-01-20T15:00:00Z" }, providers: { infinitepay: false, asaas: true },
  plans: [{ id: "completo", name: "Completo (exemplo)", price_cents: 10_990, promo_price_cents: 7_990, promo_active: true, promo_label: null, promo_ends_at: null, highlight: true, sort: 1, entitlements: {} }],
  terms: null, prices: { completo: offer(7_990, 10_990) },
  invoices: [{ id: "f1", plan_id: "completo", amount_cents: 7_990, provider: "asaas", status: "paid", checkout_url: null, paid_at: "2026-12-21T12:00:00Z", period_end: "2027-01-20T15:00:00Z", created_at: "2026-12-21T11:00:00Z" }],
};

/** Assinatura da locadora no Frota Easy: escolher plano, pagar pelo Asaas e ver faturas (antigas InfinitePay seguem listadas). */
export default function AssinaturaPage() {
  const { role, status, reload } = useOrganization();
  const [data, setData] = useState<Data | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const canPay = can(role ?? undefined, "settings");

  const load = useCallback(async () => {
    if (!isSupabaseEnabled) return setData(SAMPLE); // demonstração: sem conta nem cobrança de verdade
    const res = await fetch("/api/billing", { cache: "no-store" });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) return toast.error(json.error || "Não foi possível carregar a assinatura.");
    setData(json);
  }, []);

  // Volta do checkout InfinitePay (?fatura=&transaction_nsu=&slug=): o servidor confirma no payment_check.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const invoiceId = q.get("fatura");
    const check = invoiceId
      ? fetch("/api/billing", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "check", invoiceId, transactionNsu: q.get("transaction_nsu"), slug: q.get("slug") }) })
          .then((r) => r.json())
          .then((j) => {
            if (j.decision === "paid" || j.decision === "already") {
              toast.success("Pagamento confirmado! Sua assinatura foi renovada.");
              reload();
            } else toast.info("Pagamento em processamento. Assim que confirmar, a assinatura é renovada sozinha.");
            window.history.replaceState(null, "", "/admin/assinatura");
          })
          .catch(() => {})
      : Promise.resolve();
    check.finally(load);
  }, [load, reload]);

  const pay = async (planId: string) => {
    if (!isSupabaseEnabled) return void toast.info("Demonstração: nenhuma cobrança é criada.");
    setBusy(planId);
    try {
      const res = await fetch("/api/billing", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "checkout", planId, provider: "asaas" }) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Não foi possível gerar o pagamento.");
      window.location.assign(json.url);
    } catch (e) {
      toast.error((e as Error).message);
      setBusy(null);
    }
  };

  if (!data) return <div className="h-64 animate-pulse rounded-2xl bg-white/[0.04]" />;
  const sub = data.subscription;
  const current = data.plans.find((p) => p.id === sub?.plan_id);
  const days = daysToRenew(sub?.current_period_end ?? null);
  const trialDays = daysToRenew(sub?.trial_ends_at ?? null);
  const anyProvider = data.providers.asaas;
  const next = current ? data.prices[current.id] : null;

  return (
    <>
      <PageHeader tour="subscription" title="Assinatura" description={`Seu plano ${PLATFORM.name}, pagamento e faturas.`} />

      <section className="mb-6 grid gap-3 rounded-2xl border border-line bg-surface p-5 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <p className="text-xs text-muted">Plano atual</p>
          <p className="mt-1 font-display text-xl font-semibold">{current?.name ?? (sub?.plan_id === "trial" ? "Teste grátis" : sub?.plan_id ?? "—")}</p>
        </div>
        <div>
          <p className="text-xs text-muted">{sub?.current_period_end ? "Pago até" : "Teste grátis até"}</p>
          <p className="mt-1 font-semibold">{formatDate((sub?.current_period_end ?? sub?.trial_ends_at ?? "").slice(0, 10)) || "—"}</p>
          {(days ?? trialDays) != null && <p className="text-xs text-muted">{(days ?? trialDays)! >= 0 ? `faltam ${days ?? trialDays} dia(s)` : "vencido"}</p>}
        </div>
        <div>
          <p className="text-xs text-muted">Próximo pagamento</p>
          <p className="mt-1 font-semibold tabular-nums">{next?.status === "ok" ? brl(next.cents) : next ? "Em confirmação" : "—"}</p>
          {data.terms && <p className="text-xs text-muted">Condição de {new Date(data.terms.accepted_at).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}{data.terms.guarantee === "while_active" ? " · preço mantido" : ""}</p>}
        </div>
        <div>
          <p className="text-xs text-muted">Situação</p>
          <p className="mt-1">
            <Badge tone={status === "active" ? "success" : status === "trial" ? "warning" : "danger"}>
              {status === "active" ? "Ativa" : status === "trial" ? "Em teste" : status === "past_due" ? "Pagamento pendente" : status === "suspended" ? "Suspensa" : "—"}
            </Badge>
          </p>
        </div>
      </section>

      {!isSupabaseEnabled && <p className="mb-4 rounded-xl border border-line bg-surface p-4 text-sm text-muted">Demonstração com valores de exemplo. Na sua conta, esta tela mostra o plano e as faturas reais.</p>}
      {!canPay && <p className="mb-4 rounded-xl border border-line bg-surface p-4 text-sm text-muted">Somente o proprietário ou um administrador pode pagar a assinatura.</p>}
      {canPay && !anyProvider && <p className="mb-4 rounded-xl border border-amber-400/25 bg-amber-400/10 p-4 text-sm text-amber-200">Pagamento online indisponível no momento. Fale com a equipe {PLATFORM.name} no WhatsApp {PLATFORM.whatsapp.display}.</p>}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {data.plans.map((p) => {
          const price = data.prices[p.id];
          const ok = price?.status === "ok" ? price : null;
          return (
            <article key={p.id} className={`flex min-w-0 flex-col rounded-2xl border bg-surface p-5 ${p.highlight ? "border-[#a64dff]/60" : "border-line"}`}>
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-lg font-semibold">{p.name}</h2>
                {sub?.plan_id === p.id && <Badge tone="success">Seu plano</Badge>}
              </div>
              {ok ? (
                <>
                  {ok.listCents != null && ok.listCents > ok.cents && <p className="mt-3 text-xs text-muted">Tabela <s>{brl(ok.listCents)}</s></p>}
                  <p className="mt-1 text-3xl font-bold tabular-nums">{brl(ok.cents)}<span className="text-sm font-medium text-muted"> a cada 30 dias</span></p>
                  <p className="mt-1 text-xs text-brand-soft">{ok.text}{ok.validUntil ? ` Oferta até ${new Date(ok.validUntil).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" })} (horário de Brasília).` : ""}</p>
                </>
              ) : (
                <div className="mt-3 rounded-xl border border-amber-400/25 bg-amber-400/10 p-3 text-sm text-amber-200" role="status">
                  <p className="font-semibold">Preço em confirmação</p>
                  <p className="mt-1">{price?.status === "review" ? price.text : "Fale com o suporte para confirmar o preço."}</p>
                </div>
              )}
              {canPay && anyProvider && ok && (
                <div className="mt-5 grid gap-2">
                  <Button className="h-auto min-h-10 whitespace-normal py-2" variant={p.highlight ? "primary" : "outline"} disabled={!!busy} onClick={() => pay(p.id)}>
                    {busy === p.id ? <Loader2 className="animate-spin" /> : <CreditCard />} Pagar com {PROVIDER.asaas}
                  </Button>
                </div>
              )}
              <p className="mt-3 text-[11px] text-muted">Cada pagamento libera 30 dias. Pagando antes do vencimento, os dias se somam.</p>
            </article>
          );
        })}
      </div>

      <section className="mt-8 rounded-2xl border border-line bg-surface p-5">
        <h2 className="text-sm font-semibold">Faturas</h2>
        {!data.invoices.length ? (
          <p className="mt-3 text-sm text-muted">Nenhuma fatura ainda.</p>
        ) : (
          <ul className="mt-3 divide-y divide-line text-sm">
            {data.invoices.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <span>
                  <span className="font-medium">{data.plans.find((p) => p.id === i.plan_id)?.name ?? i.plan_id} · {brl(i.amount_cents)}</span>
                  <span className="block text-xs text-muted">{formatDate(i.created_at.slice(0, 10))} · {i.provider === "asaas" ? "Asaas" : "InfinitePay"}{i.period_end ? ` · válido até ${formatDate(i.period_end.slice(0, 10))}` : ""}</span>
                </span>
                <span className="flex items-center gap-2">
                  <Badge tone={INV_STATUS[i.status]?.tone ?? "neutral"}>{i.status === "paid" && <CheckCircle2 className="size-3" />} {i.exception === "cycle_already_paid" ? "Paga em duplicidade · em análise" : (INV_STATUS[i.status]?.label ?? i.status)}</Badge>
                  {i.status === "pending" && i.checkout_url && (
                    <a href={i.checkout_url} className="inline-flex items-center gap-1 text-xs text-brand-soft underline" target="_blank" rel="noopener noreferrer">
                      Pagar <ExternalLink className="size-3" />
                    </a>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

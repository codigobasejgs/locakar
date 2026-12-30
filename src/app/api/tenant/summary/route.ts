import { carImage } from "@/lib/vehicle-image";
import { PRIVACY_VERSION } from "@/lib/antifraud";
import { chargeFor } from "@/lib/billing";
import { loadSettings, serviceDb } from "@/lib/server/push";
import { errorResponse } from "@/lib/server/supabase";
import { corsHeaders, requireTenant, tenantOptions } from "@/lib/server/tenant";
import { getPaymentMethods, usable } from "@/lib/server/payment-methods";
import { todaySP } from "@/lib/utils";
import { fromRow } from "@/repositories/mapping";
import type { Rental } from "@/types";
import { requireOrg, scoped } from "@/lib/server/org-context";
import { hasPlanFeature } from "@/lib/server/plan";

/**
 * Tudo que a tela inicial do App do Locatário precisa, em uma chamada.
 * Parcelas já vêm com o valor do dia (multa/juros), o PIX copia e cola e o status do comprovante.
 * Nada de custo interno, fornecedor ou dado de outro cliente.
 */
export const dynamic = "force-dynamic";
const withImage = (v?: Record<string, unknown>) => (v ? { ...v, image: carImage(v.image as string | null) } : null);

export const OPTIONS = tenantOptions;

export const GET = scoped(async function GET(request: Request) {
  const headers = corsHeaders(request);
  try {
    const { db } = await requireTenant(request);
    const today = todaySP();

    // Views do locatário: só os dados dele e sem campos internos (observações da equipe, custos...).
    const [client, rentals, vehicles, proofs, consent, lastRequest, fleet, orgs] = await Promise.all([
      db.from("tenant_profile").select("*").maybeSingle(),
      db.from("tenant_rentals").select("*").order("start_date", { ascending: false }),
      db.from("tenant_vehicles").select("*"),
      db.from("payment_receipts").select("id,rental_id,receipt_id,status,rejection_reason,created_at").order("created_at", { ascending: false }),
      db.from("tenant_consents").select("policy_version,scopes,consented_at").order("consented_at", { ascending: false }).limit(1).maybeSingle(),
      db.from("rental_requests").select("*").order("created_at", { ascending: false }).limit(1).maybeSingle(),
      db.from("tenant_fleet").select("*").order("name"),
      db.rpc("my_tenant_organizations"),
    ]);
    const org = requireOrg().org;
    const b = org.branding ?? {};
    const supportPhone = (org.whatsapp || org.phone || "").replace(/\D/g, "");

    // Configurações só pelo servidor (settings é restrito à equipe): usa a chave de serviço.
    const settings = process.env.SUPABASE_SECRET_KEY ? await loadSettings(serviceDb()) : null;
    const availability = settings ? await getPaymentMethods(serviceDb(), settings) : null;
    const pixOn = Boolean(availability?.methods.some((m) => m.id === "pix_manual" && usable(m)));
    const asaasCfg = availability?.asaasConfig;
    const asaasOn = Boolean(availability?.methods.some((m) => m.id === "asaas" && usable(m)));
    const ipOn = Boolean(availability?.infinitepay.checkout);
    const rentalIds = (rentals.data ?? []).map((r) => r.id);
    // Contrato do próprio cliente: só status e ações. Link de assinatura é criado sob demanda em /api/tenant/contracts.
    const { data: signatureRows } = process.env.SUPABASE_SECRET_KEY && rentalIds.length
      ? await serviceDb().from("contracts").select("id,rental_id,status,contract_signature_processes(id,status,created_at)").in("rental_id", rentalIds).neq("status", "cancelled")
      : { data: [] };
    const contractByRental = new Map<string, { id: string; status: string; signature: { processId: string; status: string } | null }>();
    for (const c of signatureRows ?? []) {
      const processes = ((c.contract_signature_processes ?? []) as { id: string; status: string; created_at: string }[]).sort((a, b) => b.created_at.localeCompare(a.created_at));
      if (!contractByRental.has(c.rental_id)) contractByRental.set(c.rental_id, { id: c.id, status: c.status, signature: processes[0] ? { processId: processes[0].id, status: processes[0].status } : null });
    }
    const { data: transactions } = process.env.SUPABASE_SECRET_KEY && rentalIds.length
      ? await serviceDb().from("payment_transactions").select("id,provider,rental_id,receipt_id,status,billing_type,invoice_url,checkout_url,amount_cents,created_at")
        .in("rental_id", rentalIds).in("status", ["link_created"]).order("created_at", { ascending: false })
      : { data: [] };
    const asaasByReceipt = new Map<string, { id: string; billingType: string | null; invoiceUrl: string | null }>();
    const ipByReceipt = new Map<string, { id: string; url: string }>();
    for (const t of transactions ?? []) {
      const k = `${t.rental_id}:${t.receipt_id}`;
      if (t.provider === "asaas" && !asaasByReceipt.has(k)) asaasByReceipt.set(k, { id: t.id, billingType: t.billing_type, invoiceUrl: t.invoice_url });
      if (t.provider === "infinitepay" && t.checkout_url && !ipByReceipt.has(k)) ipByReceipt.set(k, { id: t.id, url: t.checkout_url });
    }

    const vehicleById = new Map((vehicles.data ?? []).map((v) => [v.id, fromRow<Record<string, unknown>>(v)]));
    const latestProof = new Map<string, { status: string; rejectionReason?: string }>();
    for (const p of proofs.data ?? []) {
      const key = `${p.rental_id}:${p.receipt_id}`;
      if (!latestProof.has(key)) latestProof.set(key, { status: p.status, rejectionReason: p.rejection_reason ?? undefined });
    }

    const list = (rentals.data ?? []).map((row) => {
      const r = fromRow<Rental>(row);
      return {
        id: r.id,
        status: r.status,
        startDate: r.startDate,
        endDate: r.endDate,
        contractType: r.contractType,
        deposit: r.deposit ?? null,
        kmStart: r.kmStart ?? null,
        kmEnd: r.kmEnd ?? null,
        delivery: r.deliveryInspection ? { at: r.deliveryInspection.at, km: r.deliveryInspection.km, fuel: r.deliveryInspection.fuel } : null,
        returned: r.returnInspection ? { at: r.returnInspection.at, km: r.returnInspection.km, fuel: r.returnInspection.fuel } : null,
        vehicle: withImage(vehicleById.get(r.vehicleId)),
        billing: r.billing ?? null,
        contract: contractByRental.get(r.id) ?? null,
        installments: r.receipts.map((x) => {
          const c = settings ? chargeFor(r, x.id, settings.pix, today) : null;
          const proof = latestProof.get(`${r.id}:${x.id}`);
          return {
            id: x.id,
            label: c?.label ?? "",
            dueDate: x.dueDate,
            amount: x.amount,
            paid: x.paid,
            paidAt: x.paidAt ?? null,
            amountPaid: x.amountPaid ?? null,
            late: c?.late ?? false,
            fee: c?.fee ?? 0,
            interest: c?.interest ?? 0,
            total: c?.total ?? x.amount,
            disputed: x.disputed === true,
            pixCode: x.paid || x.disputed || !pixOn ? null : (c?.code ?? null),
            proofStatus: proof?.status ?? null,
            rejectionReason: proof?.status === "rejected" ? (proof.rejectionReason ?? null) : null,
            infinitepay: !x.paid ? ipByReceipt.get(`${r.id}:${x.id}`) ?? null : null,
            // Cobrança Asaas em aberto desta parcela (o app mostra Pagar agora / fatura).
            asaas: (() => {
              const t = asaasByReceipt.get(`${r.id}:${x.id}`);
              return t && !x.paid ? t : null;
            })(),
          };
        }),
      };
    });

    const c = client.data ?? { id: "", name: "Locatário", cpf: "", email: null, phone: "", cnhExpiry: null, cnhNumber: null, cnhCategory: null };
    const req = lastRequest.data;
    const reqVehicle = req ? (fleet.data ?? []).find((v) => v.id === req.vehicle_id) : null;
    const pendingRequest = req
      ? {
          id: req.id,
          vehicleId: req.vehicle_id,
          vehicleName: reqVehicle?.name ?? "Veículo",
          vehicleCategory: reqVehicle?.category ?? "—",
          vehicleImage: reqVehicle ? carImage(reqVehicle.image) : null,
          startDate: req.start_date,
          endDate: req.end_date,
          planType: req.plan_type,
          rateAmount: Number(req.rate_amount),
          depositAmount: Number(req.deposit_amount ?? 0),
          status: req.status,
          rejectionReason: req.rejection_reason,
          correctionNotes: req.correction_notes,
          createdAt: req.created_at,
        }
      : null;

    return Response.json(
      {
        client: { id: c.id, name: c.name, cpf: c.cpf, email: c.email, phone: c.phone, cnhExpiry: c.cnh_expiry, cnhNumber: c.cnh_number, cnhCategory: c.cnh_category },
        rentals: list,
        fleet: (fleet.data ?? []).map((v) => ({
          id: v.id,
          name: v.name,
          category: v.category,
          transmission: v.transmission,
          fuel: v.fuel,
          seats: v.seats,
          image: carImage(v.image),
          dailyRate: v.daily_rate,
          weeklyRate: v.weekly_rate,
        })),
        pendingRequest,
        // Recursos do plano da locadora que mudam o app (ex.: vistoria periódica).
        features: { periodicCheckin: await hasPlanFeature(org.id, "periodic_checkin") },
        pix: pixOn && settings?.pix.name ? { name: settings.pix.name } : null,
        // Meios ativos (Configurações → Meios de pagamento). O app só mostra o que vier aqui.
        paymentMethods: availability?.methods.filter((m) => usable(m) && (m.id !== "infinitepay" || ipOn)).map((m) => m.id) ?? [],
        asaas: asaasOn && asaasCfg ? { methods: asaasCfg.methods, allowUndefined: asaasCfg.allow_undefined, sandbox: asaasCfg.environment === "sandbox" } : null,
        infinitepay: ipOn ? { checkout: true } : null,
        support: {
          whatsapp: supportPhone ? (supportPhone.startsWith("55") ? supportPhone : `55${supportPhone}`) : null,
          display: supportPhone ? supportPhone.replace(/^(?:55)?(\d{2})(\d{4,5})(\d{4})$/, "($1) $2-$3") : null,
          email: org.email,
          text: org.texts?.support ?? null,
        },
        // Marca da locadora (white label do app). Locadoras do usuário: seletor quando houver mais de uma.
        brand: {
          slug: org.slug,
          name: b.displayName || org.name,
          logo: b.logo ?? null,
          logoLight: b.logoLight ?? null,
          logoCompact: b.logoCompact ?? null,
          primary: b.primary ?? null,
          secondary: b.secondary ?? null,
          accent: b.accent ?? null,
          welcome: org.texts?.welcome ?? null,
        },
        organizations: ((orgs.data ?? []) as { id: string; slug: string; name: string; branding: { displayName?: string; logoCompact?: string; primary?: string } }[]).map((o) => ({
          id: o.id,
          slug: o.slug,
          name: o.branding?.displayName || o.name,
          logo: o.branding?.logoCompact ?? null,
          primary: o.branding?.primary ?? null,
          active: o.id === org.id,
        })),
        today,
        privacyVersion: PRIVACY_VERSION,
        consent: consent.data?.policy_version === PRIVACY_VERSION ? { scopes: consent.data.scopes as string[], at: consent.data.consented_at } : null,
      },
      { headers: { ...headers, "Cache-Control": "private, no-store" } },
    );
  } catch (e) {
    const res = errorResponse(e);
    Object.entries(headers).forEach(([k, v]) => res.headers.set(k, v));
    return res;
  }
});

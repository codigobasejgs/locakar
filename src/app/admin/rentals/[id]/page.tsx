"use client";

import { ChevronLeft, CircleDollarSign, Clock, Gauge, Mail, Pencil, Printer, QrCode } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { Trash2 } from "lucide-react";
import { RentalActionDialog, type RentalAction } from "@/components/admin/rental-actions";
import { RentalLink } from "@/components/admin/rental-links";
import { isOngoing } from "@/lib/reservations";
import { toast } from "sonner";
import { releaseAsaasCharge } from "@/components/admin/asaas-charge-dialog";
import { ContractPanel } from "@/components/admin/contract-panel";
import { EmailHistory } from "@/components/admin/email-history";
import { InspectionPanel } from "@/components/admin/inspection-panel";
import { TenantInspectionsPanel } from "@/components/admin/tenant-inspections-panel";
import { DetailList, PageHeader } from "@/components/admin/page-header";
import { RentalForm, emptyRentalDraft, rentalToDraft } from "@/components/admin/rental-form";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, EmptyState, StatCard } from "@/components/ui/card";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import { useCrud } from "@/hooks/use-crud";
import { sendEmailRequest } from "@/lib/api";
import { rentalDays, rentalKm, rentalPending, rentalReceived } from "@/lib/analytics";
import { INTEREST_LABEL, PERIOD_LABEL, PERIOD_UNIT, billingOf, lateCharges } from "@/lib/billing";
import { RENTAL_STATUS, ROUTES } from "@/lib/constants";
import { isSupabaseEnabled } from "@/lib/supabase/env";
import { formatCurrency, formatDate, formatNumber, hideCPF, todayISO } from "@/lib/utils";
import { receiptBalance, settleReceipt, undoSettlement } from "@/lib/finance";
import { ReceiptsPreview } from "@/components/admin/receipts-preview";

export default function RentalDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [action, setAction] = useState<RentalAction | null>(null);
  const { data, update } = useAdminData();
  const { clientById, vehicleById } = useLookups();
  const crud = useCrud("rentals", { empty: emptyRentalDraft, toDraft: rentalToDraft, noun: "Locação" });
  const rental = data!.rentals.find((r) => r.id === id);
  const today = todayISO();

  if (!rental) {
    return (
      <Card>
        <EmptyState title="Locação não encontrada" description="Ela pode ter sido excluída." />
        <div className="pb-8 text-center">
          <Button asChild variant="outline">
            <Link href={ROUTES.rentals}>Voltar para locações</Link>
          </Button>
        </div>
      </Card>
    );
  }

  const client = clientById.get(rental.clientId);
  const vehicle = vehicleById.get(rental.vehicleId);
  const received = rentalReceived(rental);
  const pending = rentalPending(rental, today);
  const km = rentalKm(rental);
  const billing = billingOf(rental);
  const linked = data!.rentals.filter((r) => r.id !== rental.id && (isOngoing(r.status) || r.status === "pending") && (r.vehicleId === rental.vehicleId || r.clientId === rental.clientId));

  const toggleReceipt = async (receiptId: string) => {
    // Ao marcar como paga, guarda a data e o valor efetivo (com multa/juros, se estava atrasada).
    const receipts = rental.receipts.map((r) =>
      r.id !== receiptId
        ? r
        : r.paid
          ? undoSettlement(r)
          : settleReceipt(r, { at: today, amount: r.dueDate < today ? lateCharges(receiptBalance(r), r.dueDate, today, billing).total : receiptBalance(r), method: r.paymentMethod }),
    );
    if (await update("rentals", rental.id, { receipts, updatedAt: rental.updatedAt })) {
      toast.success("Parcela atualizada.");
      // Marcada como paga: encerra a cobrança Asaas aberta, se houver (servidor confere no banco).
      if (receipts.find((r) => r.id === receiptId)?.paid && isSupabaseEnabled) await releaseAsaasCharge(rental.id, receiptId, "baixa manual");
    }
  };

  const sendCharge = async (receiptId: string) => {
    try {
      const to = await sendEmailRequest({ kind: "charge", rentalId: rental.id, receiptId });
      toast.success(`Cobrança com PIX enviada para ${to}.`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const sendReceipt = async (receiptId: string) => {
    try {
      const to = await sendEmailRequest({ kind: "receipt", rentalId: rental.id, receiptId });
      toast.success(`Comprovante enviado para ${to}.`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <>
      <Link href={ROUTES.rentals} className="no-print mb-4 inline-flex min-h-6 items-center gap-1 text-sm text-muted hover:text-white">
        <ChevronLeft className="size-4" /> Locações
      </Link>
      <PageHeader
        tour="rental-detail"
        title={client?.name ?? "Locação"}
        description={`${vehicle ? `${vehicle.name} · ${vehicle.plate}` : "Veículo removido"} · ${rental.contractType}`}
        actions={
          <>
            {(isOngoing(rental.status) || rental.status === "pending") && <Button onClick={() => setAction({ kind: "release", rental })}>Liberar veículo</Button>}
            <Button variant="outline" onClick={() => setAction({ kind: "delete", rental })}><Trash2 /> Excluir locação</Button>
            <Button variant="outline" onClick={() => window.print()}>
              <Printer /> Imprimir
            </Button>
            <Button onClick={() => crud.openEdit(rental)}>
              <Pencil /> Editar
            </Button>
          </>
        }
      />

      <div data-tour="rental-detail-kpis" className="mb-6 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard label="Status" value={<StatusBadge map={RENTAL_STATUS} value={rental.status} />} icon={Clock} accent />
        <StatCard label="Total recebido" value={formatCurrency(received)} icon={CircleDollarSign} hint="total por locatário" />
        <StatCard label="Em atraso" value={formatCurrency(pending)} icon={Clock} />
        <StatCard label="KM rodado" value={km != null ? `${formatNumber(km)} km` : "—"} icon={Gauge} />
      </div>

      <ReceiptsPreview rental={rental} />
      {linked.length > 0 && <Card className="no-print mb-4 space-y-2 p-4">
        <h2 className="font-semibold">Outros vínculos do motorista ou do veículo</h2>
        {linked.map((r) => <RentalLink key={r.id} rental={r} />)}
      </Card>}
      <div className="grid gap-4 *:min-w-0 xl:grid-cols-[1fr_1.2fr]">
        <Card className="p-5" data-tour="rental-detail-contract-data">
          <h2 className="mb-4 font-display text-base font-semibold">Contrato</h2>
          <DetailList
            items={[
              { label: "Período inicial", value: `${formatDate(rental.startDate)} ${rental.startTime ?? ""}` },
              { label: "Período final", value: rental.endDate ? `${formatDate(rental.endDate)} ${rental.endTime ?? ""}` : "Sem data final (até finalizar)" },
              { label: rental.endDate ? "Quantidade de diárias" : "Diárias até hoje", value: rentalDays(rental, today) },
              { label: "Dia de pagamento", value: rental.paymentWeekday },
              { label: `Parcela ${PERIOD_LABEL[billing.period].toLowerCase()}`, value: formatCurrency(billing.amount) },
              { label: "Cobranças", value: `${billing.until ? `${formatDate(billing.firstDue)} a ${formatDate(billing.until)}` : `Desde ${formatDate(billing.firstDue)}, até finalizar`}${billing.rolling ? " · uma por vez" : ""}${billing.autoSend ? " · envio automático" : ""}` },
              { label: "Caução", value: formatCurrency(rental.deposit) },
              { label: "KM inicial", value: formatNumber(rental.kmStart) },
              { label: "KM final", value: formatNumber(rental.kmEnd) },
              { label: "Telefone do locatário", value: client?.phone },
              { label: "E-mail do locatário", value: client?.email },
              { label: "CPF", value: client ? hideCPF(client.cpf) : "—" },
              { label: "Observação", value: rental.notes, wide: true },
            ]}
          />
        </Card>

        <Card>
          <CardHeader
            tour="rental-detail-installments"
            title={`Cobranças · ${PERIOD_LABEL[billing.period].toLowerCase()}`}
            description={
              billing.lateFeePercent || billing.interestPercent
                ? `Atraso: multa ${billing.lateFeePercent}% + juros ${billing.interestPercent}% ${INTEREST_LABEL[billing.interestPeriod]}${billing.graceDays ? ` após ${billing.graceDays} dia(s)` : ""}. Clique para marcar como paga.`
                : "Clique para marcar como paga / em aberto."
            }
          />
          <ul className="grid gap-2 p-5 [grid-template-columns:repeat(auto-fill,minmax(min(100%,19rem),1fr))]">
            {rental.receipts.length === 0 && <li className="text-sm text-muted">Nenhuma parcela gerada.</li>}
            {rental.receipts.map((r, i) => {
              const late = !r.cancelled && !r.paid && r.dueDate < today;
              const due = late ? lateCharges(receiptBalance(r), r.dueDate, today, billing) : null;
              return (
                <li key={r.id} className="flex items-stretch gap-1">
                  <button
                    type="button"
                    onClick={() => toggleReceipt(r.id)}
                    disabled={r.cancelled || (r.paid && !!r.settledBy)}
                    aria-pressed={r.paid}
                    className="flex min-w-0 flex-1 items-center justify-between gap-3 rounded-xl border border-line bg-white/[0.02] px-3 py-2.5 text-left text-sm transition-colors hover:border-line-strong hover:bg-white/[0.04]"
                  >
                    <span>
                      <span className="block font-medium">
                        {PERIOD_UNIT[billing.period]} {(r.n ?? i) + 1}
                      </span>
                      <span className="block text-xs text-muted">
                        {formatDate(r.dueDate)} · {formatCurrency(r.paid && r.amountPaid ? r.amountPaid : r.amount)}
                        {due && due.total > r.amount && <span className="text-red-300"> → {formatCurrency(due.total)} hoje</span>}
                      </span>
                    </span>
                    <Badge tone={r.paid ? "success" : late ? "danger" : "neutral"}>{r.paid ? "Pago" : r.cancelled ? "Cancelada" : late ? "Atrasado" : "A receber"}</Badge>
                  </button>
                  {r.cancelled ? null : r.paid ? (
                    <Button variant="ghost" size="icon" className="h-auto" aria-label={`Enviar comprovante da parcela ${i + 1}`} title="Enviar comprovante" onClick={() => sendReceipt(r.id)}>
                      <Mail />
                    </Button>
                  ) : (
                    <Button variant="ghost" size="icon" className="h-auto" aria-label={`Enviar cobrança PIX da parcela ${i + 1}`} title="Enviar cobrança com PIX" onClick={() => sendCharge(r.id)}>
                      <QrCode />
                    </Button>
                  )}
                  <Button variant="ghost" size="icon" className="no-print h-auto text-red-300" title="Excluir parcela" aria-label={`Excluir parcela ${i + 1}`} onClick={() => setAction({ kind: "receipt", rental, receipt: r })}>
                    <Trash2 />
                  </Button>
                </li>
              );
            })}
          </ul>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 *:min-w-0 xl:grid-cols-2">
        <div id="contrato" data-tour="rental-detail-contract">
          <ContractPanel rental={rental} />
        </div>
        <div id="vistorias" data-tour="rental-detail-inspections">
          <InspectionPanel rental={rental} />
        </div>
      </div>
      <TenantInspectionsPanel rental={rental} />
      <div className="mt-4">
        <EmailHistory filter={(e) => e.rentalId === rental.id} />
      </div>

      <RentalForm crud={crud} />
      {action && <RentalActionDialog action={action} close={() => setAction(null)} onDeleted={() => router.replace(ROUTES.rentals)} />}
    </>
  );
}

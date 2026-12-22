"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { RentalLink, rentalHref } from "@/components/admin/rental-links";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import { useOrganization } from "@/hooks/use-organization";
import { billingOf } from "@/lib/billing";
import { ROUTES, VEHICLE_STATUS } from "@/lib/constants";
import { assertSameOrg, pinnedOrg } from "@/lib/org-path";
import { can } from "@/lib/permissions";
import { isOngoing } from "@/lib/reservations";
import { getSupabase } from "@/lib/supabase/client";
import { isSupabaseEnabled } from "@/lib/supabase/env";
import { formatCurrency, formatDate } from "@/lib/utils";
import type { Receipt, Rental } from "@/types";

export type RentalAction = { kind: "release" | "delete"; rental: Rental } | { kind: "receipt"; rental: Rental; receipt: Receipt };
type Dependency = { label: string; href: string };

// Apenas contagens, na locadora fixada na aba. O trigger revalida os vínculos na gravação.
async function dependencies(rental: Rental, receipt?: Receipt): Promise<Dependency[]> {
  await assertSameOrg();
  const tables: [string, string, string][] = [
    ["payment_transactions", "Transações e cobranças", ROUTES.payments],
    ["payment_receipts", "Comprovantes", ROUTES.payments],
  ];
  if (!receipt) tables.push(
    ["contracts", "Contratos", `${rentalHref(rental.id)}#contrato`],
    ["vehicle_incidents", "Ocorrências", ROUTES.incidents],
    ["tenant_inspections", "Vistorias do motorista", `${rentalHref(rental.id)}#vistorias`],
  );
  const results = await Promise.all(tables.map(async ([table, label, href]) => {
    const query = getSupabase().from(table).select("id", { head: true, count: "exact" })
      .eq("organization_id", pinnedOrg()).eq("rental_id", rental.id);
    if (receipt) query.eq("receipt_id", receipt.id);
    const { error, count } = await query;
    if (error || count == null) throw new Error(`Falha ao verificar ${label.toLowerCase()}. Recarregue a página antes de excluir.`);
    return count ? [{ label: `${label}: ${count}`, href }] : [];
  }));
  return results.flat();
}

// Montado apenas para a ação escolhida. O alvo é o mesmo registro exibido na confirmação.
export function RentalActionDialog({ action, close, onDeleted }: { action: RentalAction; close: () => void; onDeleted?: () => void }) {
  const { rental, kind } = action;
  const receipt = kind === "receipt" ? action.receipt : undefined;
  const { data, update, remove } = useAdminData();
  const { role } = useOrganization();
  const { clientName, vehicleLabel, vehicleById } = useLookups();
  const [busy, setBusy] = useState(false);
  const [release, setRelease] = useState(kind === "release");
  const [error, setError] = useState("");
  const [remote, setRemote] = useState<Dependency[] | null>(isSupabaseEnabled && kind !== "release" ? null : []);
  const canRelease = isOngoing(rental.status) || rental.status === "pending";
  const pending = rental.status === "pending";
  const allowed = can(role ?? undefined, release ? "operate" : "finance") && (release || !!receipt || can(role ?? undefined, "operate"));
  const other = data!.rentals.filter((r) => r.id !== rental.id && isOngoing(r.status) && (r.vehicleId === rental.vehicleId || r.clientId === rental.clientId));
  const vehicle = vehicleById.get(rental.vehicleId);
  const payments = `${ROUTES.payments}?${new URLSearchParams({ locacao: rental.id, ...(receipt ? { parcela: receipt.id } : {}) })}`;
  const open = rental.receipts.filter((r) => !r.paid && !r.cancelled);
  const blockers = [...(remote ?? [])];
  const selected = receipt ? [receipt] : rental.receipts;
  if (selected.some((r) => r.paid)) blockers.push({ label: "Parcela paga: confira a baixa", href: ROUTES.payments });
  if (selected.some((r) => r.proofUrl)) blockers.push({ label: "Comprovante anexado", href: ROUTES.payments });
  if (!receipt && (rental.deliveryInspection || rental.returnInspection)) blockers.push({ label: "Vistoria da locadora", href: `${rentalHref(rental.id)}#vistorias` });
  if (!isSupabaseEnabled && !receipt && data!.contracts.some((c) => c.rentalId === rental.id)) blockers.push({ label: "Contrato vinculado", href: `${rentalHref(rental.id)}#contrato` });

  useEffect(() => {
    if (kind === "release" || !isSupabaseEnabled) return;
    let active = true;
    dependencies(rental, receipt).then((items) => { if (active) setRemote(items); }, (e: Error) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [kind, rental, receipt]);

  const label = release ? (pending ? "Cancelar locação pendente" : "Finalizar locação") : receipt ? "Excluir parcela" : "Excluir locação";
  const disabled = busy || !allowed || (release ? !canRelease : !remote || blockers.length > 0);
  async function confirm() {
    if (disabled) return;
    setBusy(true);
    try {
      if (release) {
        if (!await update("rentals", rental.id, { status: pending ? "cancelled" : "finished", updatedAt: rental.updatedAt })) return;
        toast.success(pending ? "Locação pendente cancelada." : "Locação finalizada. Histórico mantido.");
      } else if (receipt) {
        const billing = billingOf(rental);
        const excludedDates = [...new Set([...(billing.excludedDates ?? []), receipt.dueDate])];
        if (!await update("rentals", rental.id, {
          receipts: rental.receipts.filter((r) => r.id !== receipt.id), billing: { ...billing, excludedDates }, updatedAt: rental.updatedAt,
        })) return;
        toast.success("Parcela excluída. A situação da locação não mudou.");
      } else {
        if (!await remove("rentals", rental.id, rental.updatedAt)) return;
        toast.success("Locação excluída.");
        onDeleted?.();
      }
      close();
    } finally { setBusy(false); }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && close()} title={`${label}?`}
      description={`${clientName(rental.clientId)} · ${vehicleLabel(rental.vehicleId)} · ${formatDate(rental.startDate)} a ${formatDate(rental.endDate)}`}
      footer={<>
        <Button variant="outline" disabled={busy} onClick={close}>Voltar</Button>
        {!receipt && !release && canRelease && <Button variant="outline" disabled={busy} onClick={() => setRelease(true)}>Liberar veículo</Button>}
        <Button variant={release ? "primary" : "danger"} disabled={disabled} onClick={confirm}>{busy ? "Salvando…" : label}</Button>
      </>}>
      <div className="space-y-3 text-sm">
        {release ? <p>Encerra o vínculo desta locação sem excluir o cadastro, o contrato ou as parcelas. Há {open.length} parcela(s) em aberto. Cobranças já emitidas não serão canceladas. Revise-as em Pagamentos.</p>
          : receipt ? <p>Remover definitivamente a parcela de <strong>{formatCurrency(receipt.amount)}</strong> com vencimento em {formatDate(receipt.dueDate)}? Isso não libera o veículo.</p>
          : <p>A exclusão é definitiva e remove as {rental.receipts.length} parcela(s) desta locação. Para manter o histórico, prefira liberar o veículo.</p>}
        {!allowed && <p role="alert">Seu perfil não permite esta ação.</p>}
        {!release && !remote && <p role="status">{error || "Verificando vínculos…"}</p>}
        {!release && blockers.length > 0 && <div className="space-y-1 rounded-xl border border-line p-3">
          <p className="font-semibold">Vínculos que impedem a exclusão</p>
          {blockers.map((b) => <Link key={b.label} href={b.href === ROUTES.payments ? payments : b.href} onClick={close} className="block text-brand-soft underline">{b.label}</Link>)}
          {receipt && <p>Para manter o histórico sem cobrar, consulte a opção de cancelamento em Pagamentos.</p>}
        </div>}
        {!receipt && other.length > 0 && <div className="space-y-2"><p className="text-amber-300">Outras locações ainda ocupam o veículo ou o motorista:</p>{other.map((r) => <RentalLink key={r.id} rental={r} />)}</div>}
        {!receipt && vehicle && !["available", "rented"].includes(vehicle.status) && <p>O estado do veículo será mantido: {VEHICLE_STATUS[vehicle.status].label}.</p>}
        {kind !== "release" && <Link href={rentalHref(rental.id)} onClick={close} className="block text-brand-soft underline">Ver locação e parcelas</Link>}
      </div>
    </Dialog>
  );
}

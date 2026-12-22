"use client";

import Link from "next/link";
import { useMemo } from "react";
import { DeleteDialog } from "@/components/admin/crud-dialogs";
import { Dialog } from "@/components/ui/dialog";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import { RENTAL_STATUS, RESERVATION_STATUS, ROUTES } from "@/lib/constants";
import { isOngoing } from "@/lib/reservations";
import { formatCurrency, formatDate, formatPeriod } from "@/lib/utils";
import { rentalReceived } from "@/lib/analytics";
import type { Rental } from "@/types";

type Field = "vehicleId" | "clientId";
export const rentalHref = (id: string) => `${ROUTES.rentals}/${encodeURIComponent(id)}`;

export function useRentalLinks(field: Field) {
  const { data } = useAdminData();
  const { clientName, vehicleLabel } = useLookups();
  return useMemo(() => {
    const links = new Map<string, { id: string; label: string }[]>();
    for (const r of data?.rentals ?? []) {
      if (!isOngoing(r.status) && r.status !== "pending") continue;
      const label = field === "vehicleId" ? clientName(r.clientId) : vehicleLabel(r.vehicleId);
      const entries = links.get(r[field]) ?? [];
      entries.push({ id: r.id, label: `${label} · ${RENTAL_STATUS[r.status].label}` });
      links.set(r[field], entries);
    }
    return links;
  }, [data?.rentals, field, clientName, vehicleLabel]);
}

export function RentalShortcuts({ links }: { links?: { id: string; label: string }[] }) {
  return links?.map(({ id, label }) => (
    <Link key={id} href={rentalHref(id)} prefetch={false} onClick={(e) => e.stopPropagation()} className="mt-1 block text-xs text-brand-soft underline underline-offset-2">
      {label} · Ver locação
    </Link>
  ));
}

export function RentalLink({ rental: r }: { rental: Rental }) {
  const { clientName, vehicleLabel } = useLookups();
  return (
    <Link href={rentalHref(r.id)} prefetch={false} className="block rounded-xl border border-line p-3 text-sm hover:border-brand-soft">
      <span className="block font-semibold text-brand-soft">{vehicleLabel(r.vehicleId)} · {clientName(r.clientId)}</span>
      <span className="block text-xs text-muted">{formatPeriod(r.startDate, r.endDate)} · {RENTAL_STATUS[r.status].label} · Recebido: {formatCurrency(rentalReceived(r))}</span>
      <span className="text-xs">{isOngoing(r.status) ? "Abrir para liberar o veículo" : r.status === "pending" ? "Ver pendência do período" : "Ver histórico (não ocupa o veículo)"}</span>
    </Link>
  );
}

export function RentalLinks({ field, id, deleting }: {
  field: Field; id: string; deleting?: { cancel: () => void; confirm: () => Promise<void>; what: string };
}) {
  const { data } = useAdminData();
  const { clientName, vehicleLabel } = useLookups();
  const rentals = data!.rentals.filter((r) => r[field] === id).sort((a, b) => Number(isOngoing(b.status)) - Number(isOngoing(a.status)) || b.startDate.localeCompare(a.startDate));
  const reservations = data!.reservations.filter((r) => r[field] === id);
  const fines = field === "vehicleId" ? data!.fines.filter((f) => f.vehicleId === id) : [];
  if (deleting && !rentals.length && !reservations.length && !fines.length) {
    return <DeleteDialog open onCancel={deleting.cancel} onConfirm={deleting.confirm} what={deleting.what} />;
  }
  const content = (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">Locações ({rentals.length}) e reservas ({reservations.length})</h3>
      {rentals.map((r) => <RentalLink key={r.id} rental={r} />)}
      {reservations.map((r) => (
        <Link key={r.id} href={ROUTES.reservations} className="block text-sm text-brand-soft underline">
          Reserva {RESERVATION_STATUS[r.status].label} · {clientName(r.clientId)} · {vehicleLabel(r.vehicleId)} · {formatDate(r.startDate)} a {formatDate(r.endDate)}
        </Link>
      ))}
      {fines.length > 0 && <Link href={ROUTES.fines} className="block text-sm text-brand-soft underline">Multas: {fines.map((f) => f.noticeNumber).join(", ")}</Link>}
    </section>
  );
  return deleting ? (
    <Dialog open onOpenChange={(open) => !open && deleting.cancel()} title="Vínculos que impedem a exclusão" description={`Não é preciso excluir ${deleting.what} para fazer outra locação. Abra a locação em curso e escolha Liberar veículo. O histórico continua vinculado ao cadastro.`}>
      {content}
    </Dialog>
  ) : content;
}

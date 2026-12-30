"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ReturnUnit } from "@/components/admin/return-unit";
import { RentalLink, rentalHref } from "@/components/admin/rental-links";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Checkbox, Field, Input } from "@/components/ui/form";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import { useOrganization } from "@/hooks/use-organization";
import { billingOf, closeRental, dueAt } from "@/lib/billing";
import { releaseOpenCharges } from "@/components/admin/asaas-charge-dialog";
import { ROUTES, VEHICLE_STATUS } from "@/lib/constants";
import { assertSameOrg, pinnedOrg } from "@/lib/org-path";
import { can } from "@/lib/permissions";
import { isOngoing } from "@/lib/reservations";
import { getSupabase } from "@/lib/supabase/client";
import { isSupabaseEnabled } from "@/lib/supabase/env";
import { formatCurrency, formatDate, formatPeriod, todaySP } from "@/lib/utils";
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

/** O servidor confere o papel, encerra cobranças e assinaturas externas e só então apaga. */
async function deleteOnServer(rental: Rental, force: boolean): Promise<{ deleted: boolean; pending?: string[] }> {
  await assertSameOrg();
  const res = await fetch("/api/rentals/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rentalId: rental.id, version: rental.updatedAt, force }),
  });
  const json = await res.json().catch(() => ({}));
  if (Array.isArray(json.pending)) return { deleted: false, pending: json.pending };
  if (!res.ok || !json.deleted) throw new Error(json.error ?? "Não foi possível excluir a locação. Recarregue a página e confira.");
  return { deleted: true };
}

const CONFIRM_WORD = "EXCLUIR";

// Montado apenas para a ação escolhida. O alvo é o mesmo registro exibido na confirmação.
export function RentalActionDialog({ action, close, onDeleted }: { action: RentalAction; close: () => void; onDeleted?: () => void }) {
  const { rental, kind } = action;
  const receipt = kind === "receipt" ? action.receipt : undefined;
  const { data, update, remove, forgetRental } = useAdminData();
  const { role } = useOrganization();
  const { clientName, vehicleLabel, vehicleById } = useLookups();
  const [busy, setBusy] = useState(false);
  const [release, setRelease] = useState(kind === "release");
  const [error, setError] = useState("");
  const [remote, setRemote] = useState<Dependency[] | null>(isSupabaseEnabled && kind !== "release" ? null : []);
  const [typed, setTyped] = useState("");
  const [unresolved, setUnresolved] = useState<string[]>([]);
  const [force, setForce] = useState(false);
  const [cancelFuture, setCancelFuture] = useState(true);
  const [unit, setUnit] = useState("");
  const closed = closeRental(rental, todaySP(), cancelFuture);
  const futureCount = closeRental(rental, todaySP()).cancelledIds.length;
  const canRelease = isOngoing(rental.status) || rental.status === "pending";
  const pending = rental.status === "pending";
  const deleting = kind === "delete" && !release;
  // Excluir a locação é só do proprietário; o servidor e o banco conferem de novo.
  const allowed = deleting ? role === "owner" : can(role ?? undefined, release ? "operate" : "finance");
  const other = data!.rentals.filter((r) => r.id !== rental.id && isOngoing(r.status) && (r.vehicleId === rental.vehicleId || r.clientId === rental.clientId));
  const vehicle = vehicleById.get(rental.vehicleId);
  const payments = `${ROUTES.payments}?${new URLSearchParams({ locacao: rental.id, ...(receipt ? { parcela: receipt.id } : {}) })}`;
  const open = rental.receipts.filter((r) => !r.paid && !r.cancelled);
  const paid = rental.receipts.filter((r) => r.paid);
  const received = paid.reduce((sum, r) => sum + (r.amountPaid ?? r.amount), 0);
  const blockers = [...(remote ?? [])];
  const selected = receipt ? [receipt] : rental.receipts;
  if (selected.some((r) => r.paid)) blockers.push({ label: receipt ? "Parcela paga: confira a baixa" : `Parcelas pagas: ${paid.length} · ${formatCurrency(received)} recebidos`, href: ROUTES.payments });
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
  const disabled = busy || !allowed || (release ? !canRelease : !remote || (deleting ? typed.trim().toUpperCase() !== CONFIRM_WORD || (unresolved.length > 0 && !force) : blockers.length > 0));
  async function confirm() {
    if (disabled) return;
    setBusy(true);
    try {
      if (release) {
        if (!await update("rentals", rental.id, { status: pending ? "cancelled" : "finished", endDate: closed.endDate, receipts: closed.receipts, ...(unit && !pending ? { returnUnitId: unit } : {}), updatedAt: rental.updatedAt })) return;
        await releaseOpenCharges(rental.id, closed.cancelledIds);
        toast.success(pending ? "Locação pendente cancelada." : "Locação finalizada. Histórico mantido.");
      } else if (receipt) {
        const billing = billingOf(rental);
        // Guarda a data da agenda (não a editada): a mesma semana não volta.
        const slot = receipt.n == null ? receipt.dueDate : dueAt(billing.firstDue, billing.period, receipt.n);
        const excludedDates = [...new Set([...(billing.excludedDates ?? []), slot])];
        if (!await update("rentals", rental.id, {
          receipts: rental.receipts.filter((r) => r.id !== receipt.id), billing: { ...billing, excludedDates }, updatedAt: rental.updatedAt,
        })) return;
        toast.success("Parcela excluída. A situação da locação não mudou.");
      } else {
        if (isSupabaseEnabled) {
          const result = await deleteOnServer(rental, force);
          if (!result.deleted) { setUnresolved(result.pending ?? []); return; }
          await forgetRental(rental.id);
        } else {
          for (const c of data!.contracts.filter((c) => c.rentalId === rental.id)) if (!await remove("contracts", c.id)) return;
          if (!await remove("rentals", rental.id, rental.updatedAt)) return;
        }
        toast.success("Locação excluída com os vínculos dela. Cliente e veículo foram mantidos.");
        onDeleted?.();
      }
      close();
    } catch (e) {
      toast.error((e as Error).message);
    } finally { setBusy(false); }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && close()} title={`${label}?`}
      description={`${clientName(rental.clientId)} · ${vehicleLabel(rental.vehicleId)} · ${formatPeriod(rental.startDate, rental.endDate)}`}
      footer={<>
        <Button variant="outline" disabled={busy} onClick={close}>Voltar</Button>
        {!receipt && !release && canRelease && <Button variant="outline" disabled={busy} onClick={() => setRelease(true)}>Liberar veículo</Button>}
        <Button variant={release ? "primary" : "danger"} disabled={disabled} onClick={confirm}>{busy ? (deleting ? "Excluindo…" : "Salvando…") : label}</Button>
      </>}>
      <div className="space-y-3 text-sm">
        {release ? <>
          <p>Encerra a locação, libera o veículo e para de criar parcelas. O cadastro, o contrato e o histórico ficam.</p>
          {open.length - futureCount > 0 && <p>{open.length - futureCount} parcela(s) já vencida(s) continuam em aberto, como dívida do cliente.</p>}
          {futureCount > 0 && <Checkbox label={`Cancelar ${futureCount} parcela(s) que ainda não venceu(ram)`} checked={cancelFuture} disabled={busy} onChange={(e) => setCancelFuture(e.target.checked)} />}
          {!pending && <ReturnUnit rental={rental} value={unit} onChange={setUnit} disabled={busy} />}
        </>
          : receipt ? <p>Remover definitivamente a parcela de <strong>{formatCurrency(receipt.amount)}</strong> com vencimento em {formatDate(receipt.dueDate)}? Isso não libera o veículo.</p>
          : <p>Apaga esta locação e as {rental.receipts.length} parcela(s) dela. O cliente e o veículo continuam cadastrados. Para manter o histórico, prefira liberar o veículo.</p>}
        {!allowed && <p role="alert">{deleting ? "Somente o proprietário da locadora pode excluir uma locação." : "Seu perfil não permite esta ação."}</p>}
        {!release && !remote && <p role="status">{error || "Verificando vínculos…"}</p>}
        {!release && blockers.length > 0 && <div className="space-y-1 rounded-xl border border-line p-3">
          <p className="font-semibold">{deleting ? "Vínculos que serão apagados junto" : "Vínculos que impedem a exclusão"}</p>
          {blockers.map((b) => <Link key={b.label} href={b.href === ROUTES.payments ? payments : b.href} onClick={close} className="block text-brand-soft underline">{b.label}</Link>)}
          {receipt && <p>Para manter o histórico sem cobrar, consulte a opção de cancelamento em Pagamentos.</p>}
        </div>}
        {deleting && allowed && remote && <div className="space-y-3 rounded-xl border border-red-500/40 bg-red-500/5 p-3">
          {paid.length > 0 && <p className="text-red-300">Os {formatCurrency(received)} recebidos nesta locação saem do Financeiro e dos relatórios.</p>}
          {isSupabaseEnabled && <p>Cobranças Asaas em aberto e contratos em assinatura na Autentique são cancelados antes. O Asaas não devolve valores já pagos.</p>}
          {unresolved.length > 0 && <div role="alert" className="space-y-2">
            <p className="font-semibold text-amber-300">Nada foi excluído ainda. Não consegui encerrar fora do sistema:</p>
            <ul className="list-disc pl-5">{unresolved.map((u) => <li key={u}>{u}</li>)}</ul>
            <Checkbox label="Excluir mesmo assim. Vou resolver esses itens direto no provedor." checked={force} disabled={busy} onChange={(e) => setForce(e.target.checked)} />
          </div>}
          <Field label={`Digite ${CONFIRM_WORD} para confirmar`} htmlFor="confirm-delete-rental">
            <Input id="confirm-delete-rental" autoComplete="off" value={typed} disabled={busy} onChange={(e) => setTyped(e.target.value)} />
          </Field>
        </div>}
        {!receipt && other.length > 0 && <div className="space-y-2"><p className="text-amber-300">Outras locações ainda ocupam o veículo ou o motorista:</p>{other.map((r) => <RentalLink key={r.id} rental={r} />)}</div>}
        {!receipt && vehicle && !["available", "rented"].includes(vehicle.status) && <p>O estado do veículo será mantido: {VEHICLE_STATUS[vehicle.status].label}.</p>}
        {kind !== "release" && <Link href={rentalHref(rental.id)} onClick={close} className="block text-brand-soft underline">Ver locação e parcelas</Link>}
      </div>
    </Dialog>
  );
}

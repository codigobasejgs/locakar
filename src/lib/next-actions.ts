/** Fila "Próxima ação" do painel: o que precisa de alguém agora, com prazo, valor, responsável e onde resolver. Puro. */
import { billingOf, lateCharges } from "./billing";
import { ROUTES, type Tone } from "./constants";
import { cents, receiptBalance } from "./finance";
import { isOngoing } from "./reservations";
import type { Collections } from "@/repositories/types";
import { addDays } from "./utils";

export interface NextAction { id: string; area: "operation" | "finance" | "legal"; tone: Tone; title: string; detail: string; due: string; time?: string; cents?: number; who?: string; href: string; action: string }

const RANK: Record<string, number> = { danger: 0, warning: 1, info: 2 };
/** Atrasado primeiro, depois o prazo mais próximo; empate pelo maior valor. */
export const sortActions = (list: NextAction[]) => [...list].sort((a, b) => (RANK[a.tone] ?? 3) - (RANK[b.tone] ?? 3) || a.due.localeCompare(b.due) || (a.time ?? "99").localeCompare(b.time ?? "99") || (b.cents ?? 0) - (a.cents ?? 0));

export function nextActions(data: Pick<Collections, "rentals" | "reservations" | "vehicles" | "clients" | "fines">, today: string): NextAction[] {
  const out: NextAction[] = [], soon = addDays(today, 1), name = (id?: string) => data.clients.find((c) => c.id === id)?.name ?? "Cliente", car = (id: string) => { const v = data.vehicles.find((x) => x.id === id); return v ? `${v.name} · ${v.plate}` : "Veículo"; };

  for (const r of data.rentals) {
    if (isOngoing(r.status) && r.endDate && r.endDate <= soon) out.push({ id: `return-${r.id}`, area: "operation", tone: r.endDate < today ? "danger" : "warning", title: r.endDate < today ? "Devolução atrasada" : r.endDate === today ? "Devolução hoje" : "Devolução amanhã", detail: `${car(r.vehicleId)}, com ${name(r.clientId)}`, due: r.endDate, time: r.endTime, href: `${ROUTES.rentals}/${r.id}`, action: "Receber veículo" });
    if (r.status === "cancelled") continue;
    // Contestada não é cobrada: sai da fila de atraso e fica com o jurídico.
    const late = r.receipts.filter((x) => !x.disputed && x.dueDate < today && receiptBalance(x) > 0);
    if (late.length) out.push({ id: `late-${r.id}`, area: "finance", tone: "danger", title: `${late.length} parcela${late.length > 1 ? "s" : ""} em atraso`, detail: `${name(r.clientId)}, com multa e juros até hoje`, due: late.map((x) => x.dueDate).sort()[0], cents: late.reduce((n, x) => n + cents(lateCharges(receiptBalance(x), x.dueDate, today, billingOf(r)).total), 0), href: `${ROUTES.rentals}/${r.id}`, action: "Cobrar" });
    const proof = r.receipts.filter((x) => x.proofUrl && !x.paid && !x.cancelled);
    if (proof.length) out.push({ id: `proof-${r.id}`, area: "finance", tone: "warning", title: "Comprovante para conferir", detail: name(r.clientId), due: proof[0].dueDate, cents: proof.reduce((n, x) => n + cents(receiptBalance(x)), 0), href: ROUTES.payments, action: "Conferir" });
  }

  for (const b of data.reservations) {
    if (b.status !== "pending" && b.status !== "confirmed") continue;
    if (b.endDate < today || b.startDate > addDays(today, 3)) continue;
    const vehicle = data.vehicles.find((v) => v.id === b.vehicleId), holder = data.rentals.find((r) => r.vehicleId === b.vehicleId && isOngoing(r.status) && r.clientId !== b.clientId && (!r.endDate || r.endDate >= b.startDate || r.endDate < today));
    const risk = holder ? `o carro está com ${name(holder.clientId)}${holder.endDate ? "" : ", sem data de devolução"}` : vehicle?.status === "maintenance" ? "o carro está na oficina" : vehicle?.status === "sold" ? "o carro foi vendido" : null;
    if (risk) out.push({ id: `risk-${b.id}`, area: "operation", tone: "danger", title: "Reserva em risco", detail: `${name(b.clientId)} espera ${car(b.vehicleId)}, mas ${risk}`, due: b.startDate, time: b.startTime, href: ROUTES.reservations, action: "Resolver" });
    else if (b.startDate <= soon) out.push({ id: `pickup-${b.id}`, area: "operation", tone: b.startDate < today ? "danger" : "info", title: b.startDate < today ? "Entrega não registrada" : b.startDate === today ? "Entrega hoje" : "Entrega amanhã", detail: `${car(b.vehicleId)}, para ${name(b.clientId)}`, due: b.startDate, time: b.startTime, href: ROUTES.reservations, action: "Preparar entrega" });
  }

  for (const f of data.fines) if (f.status === "identify" && f.driverIdDeadline && f.driverIdDeadline <= addDays(today, 5)) out.push({ id: `fine-${f.id}`, area: "legal", tone: f.driverIdDeadline < today ? "danger" : "warning", title: "Indicar condutor", detail: `Auto ${f.noticeNumber}, ${car(f.vehicleId)}`, due: f.driverIdDeadline, cents: cents(f.amount), href: ROUTES.fines, action: "Indicar" });
  return sortActions(out);
}

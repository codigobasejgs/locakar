/**
 * Item 18: utilização por tempo real de posse, margem por veículo e simulação de preço. Puro, em centavos.
 * Nada aqui muda tarifa: é cálculo com premissas à mostra.
 */
import { cashFlow, cents } from "./finance";
import type { Collections } from "@/repositories/types";
import type { FleetVehicle, Maintenance, Rental } from "@/types";

const DAY = 86_400_000;
const at = (iso: string) => Date.parse(iso.length === 10 ? `${iso}T00:00:00Z` : iso);
type Span = [number, number];

/** Junta intervalos sobrepostos: dois registros do mesmo período não contam o dia duas vezes. */
export function mergeSpans(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const [a, b] of spans.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}
const length = (s: Span[]) => s.reduce((n, [a, b]) => n + b - a, 0);
const clip = (s: Span[], a: number, b: number) => s.map(([x, y]) => [Math.max(x, a), Math.min(y, b)] as Span).filter(([x, y]) => y > x);
/** a − b */
function subtract(a: Span[], b: Span[]): Span[] {
  let out = a;
  for (const [x, y] of b) out = out.flatMap(([p, q]) => [[p, Math.min(q, x)], [Math.max(p, y), q]] as Span[]).filter(([p, q]) => q > p);
  return out;
}

export interface Possession { vehicleId: string; fromAt: string; toAt?: string | null; rentalId?: string | null }
export interface Usage {
  /** Denominador: dias em que o veículo fazia parte da frota no período. */
  fleetDays: number;
  rentedDays: number;
  workshopDays: number;
  idleDays: number;
  /** Alugados ÷ dias de frota. null = sem dias no período. */
  rate: number | null;
}

/** Posse registrada tem prioridade; sem ela, usa as datas da locação (dia final conta inteiro). */
export function rentedSpans(vehicleId: string, rentals: Pick<Rental, "id" | "vehicleId" | "startDate" | "endDate" | "status">[], possessions: Possession[], now: number): Span[] {
  const mine = possessions.filter((p) => p.vehicleId === vehicleId), known = new Set(possessions.map((p) => p.rentalId).filter(Boolean));
  return mergeSpans([
    ...mine.map((p) => [at(p.fromAt), p.toAt ? at(p.toAt) : now] as Span),
    ...rentals.filter((r) => r.vehicleId === vehicleId && !["cancelled", "pending"].includes(r.status) && !known.has(r.id)).map((r) => [at(r.startDate), r.status === "finished" && r.endDate ? at(r.endDate) + DAY : now] as Span),
  ]);
}

export function vehicleUsage(v: FleetVehicle, data: { rentals: Rental[]; maintenance: Maintenance[]; possessions?: Possession[] }, from: string, to: string, now = Date.now()): Usage {
  const start = Math.max(at(from), at(v.inServiceOn ?? v.purchaseDate ?? from)), end = Math.min(at(to) + DAY, now, v.soldOn ? at(v.soldOn) : Infinity);
  if (end <= start) return { fleetDays: 0, rentedDays: 0, workshopDays: 0, idleDays: 0, rate: null };
  const rented = clip(rentedSpans(v.id, data.rentals, data.possessions ?? [], now), start, end);
  const shop = subtract(clip(mergeSpans(data.maintenance.filter((m) => m.vehicleId === v.id && m.blockFrom && m.blockStatus === "approved").map((m) => [at(m.blockFrom!), m.blockTo ? at(m.blockTo) : at(m.blockFrom!) + DAY])), start, end), rented);
  const days = (ms: number) => Math.round((ms / DAY) * 100) / 100, fleet = end - start, r = length(rented), w = length(shop);
  return { fleetDays: days(fleet), rentedDays: days(r), workshopDays: days(w), idleDays: days(fleet - r - w), rate: Math.round((r / fleet) * 1000) / 10 };
}

export interface MarginRow extends Usage {
  vehicle: FleetVehicle;
  incomeCents: number;
  costCents: number;
  feeCents: number;
  marginCents: number;
  /** Margem de caixa por dia alugado. null = nenhum dia alugado. */
  perDayCents: number | null;
  /** Cenário: perda de valor no período. null = falta custo de compra. */
  depreciationCents: number | null;
  afterDepreciationCents: number | null;
  missing: string[];
}
export interface MarginAssumptions { usefulMonths: number; residualPercent: number }
export const DEFAULT_ASSUMPTIONS: MarginAssumptions = { usefulMonths: 60, residualPercent: 50 };

export function marginRows(data: Collections, from: string, to: string, opts: { possessions?: Possession[]; fees?: { vehicleId: string; cents: number }[]; assumptions?: MarginAssumptions; now?: number } = {}): MarginRow[] {
  const a = opts.assumptions ?? DEFAULT_ASSUMPTIONS, flow = cashFlow(data, from, to);
  return data.vehicles.filter((v) => !v.soldOn || v.soldOn >= from).filter((v) => v.status !== "sold" || v.soldOn).map((vehicle) => {
    const usage = vehicleUsage(vehicle, { rentals: data.rentals, maintenance: data.maintenance, possessions: opts.possessions }, from, to, opts.now);
    const mine = flow.filter((f) => f.vehicleId === vehicle.id), sum = (xs: typeof flow) => xs.reduce((n, x) => n + cents(x.amount), 0);
    const incomeCents = sum(mine.filter((f) => f.source === "receipt" || f.source === "refund")), costCents = Math.abs(sum(mine.filter((f) => f.source !== "receipt" && f.source !== "refund")));
    const feeCents = (opts.fees ?? []).filter((f) => f.vehicleId === vehicle.id).reduce((n, f) => n + f.cents, 0), marginCents = incomeCents - costCents - feeCents;
    const months = vehicle.usefulMonths ?? a.usefulMonths, value = vehicle.purchaseValue ? cents(vehicle.purchaseValue) : null, residual = vehicle.residualValue != null ? cents(vehicle.residualValue) : value != null ? Math.round((value * a.residualPercent) / 100) : null;
    const depreciationCents = value != null && residual != null ? Math.max(0, Math.round(((value - residual) / (months * 30.4375)) * usage.fleetDays)) : null;
    const missing = [value == null && "valor de compra", !vehicle.purchaseDate && !vehicle.inServiceOn && "data de entrada na frota", vehicle.status === "sold" && !vehicle.soldOn && "data da venda"].filter(Boolean) as string[];
    return { vehicle, ...usage, incomeCents, costCents, feeCents, marginCents, perDayCents: usage.rentedDays > 0 ? Math.round(marginCents / usage.rentedDays) : null, depreciationCents, afterDepreciationCents: depreciationCents == null ? null : marginCents - depreciationCents, missing };
  });
}

export interface PriceInput { monthlyCostCents: number; monthlyDepreciationCents: number; variablePerDayCents: number; feePercent: number; occupancyPercent: number; targetMarginPercent: number; currentDailyCents: number; discountPercent: number }
/**
 * Diária mínima = (custo do mês + perda de valor) ÷ dias alugados + custo por dia, sobre o que sobra após tarifa e margem desejada.
 * Ocupação mínima = dias que cobrem o custo com o preço praticado.
 */
export function priceSimulation(i: PriceInput) {
  const days = (30.4375 * i.occupancyPercent) / 100, fixed = i.monthlyCostCents + i.monthlyDepreciationCents, keep = 1 - i.feePercent / 100, offer = Math.round(i.currentDailyCents * (1 - i.discountPercent / 100));
  const per = (margin: number) => (days > 0 && keep - margin / 100 > 0 ? Math.ceil((fixed / days + i.variablePerDayCents) / (keep - margin / 100)) : null);
  const net = offer * keep - i.variablePerDayCents, breakEven = per(0), target = per(i.targetMarginPercent);
  return { rentedDays: Math.round(days * 10) / 10, offerCents: offer, breakEvenCents: breakEven, targetCents: target, monthlyResultCents: Math.round(net * days - fixed), minOccupancyPercent: net > 0 ? Math.round((fixed / net / 30.4375) * 1000) / 10 : null, belowMinimum: breakEven == null || offer < breakEven };
}

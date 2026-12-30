"use client";

import { Download, Pencil } from "lucide-react";
import { useMemo, useState } from "react";
import { DateRangeFilter } from "@/components/admin/date-range-filter";
import { ModulePage, Section, brl, parseCents, rows, useAction, useModuleQuery } from "@/components/modules/kit";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/form";
import { useAdminData } from "@/hooks/use-admin-data";
import { allRows } from "@/lib/all-rows";
import { downloadCSV, presetDateRange, type DateRange } from "@/lib/analytics";
import { DEFAULT_ASSUMPTIONS, marginRows, priceSimulation, type Possession } from "@/lib/margin";
import { cn, todaySP } from "@/lib/utils";
import type { FleetVehicle } from "@/types";

const pct = (v: number | null) => (v == null ? "—" : `${v.toLocaleString("pt-BR")}%`);

export default function MarginPage() {
  const { data, update } = useAdminData();
  const today = todaySP();
  const [range, setRange] = useState<DateRange>(() => presetDateRange("last_3_months", today));
  const [months, setMonths] = useState(String(DEFAULT_ASSUMPTIONS.usefulMonths)), [residual, setResidual] = useState(String(DEFAULT_ASSUMPTIONS.residualPercent));
  const [sim, setSim] = useState({ vehicle: "", occupancy: "70", fee: "2", margin: "15", variable: "0", discount: "0", daily: "" });
  const query = useModuleQuery(async (db) => {
    const [possession, fees] = await Promise.all([rows<{ vehicle_id: string; rental_id: string | null; from_at: string; to_at: string | null }>(allRows(db.from("vehicle_possession").select("vehicle_id,rental_id,from_at,to_at").is("superseded_at", null).order("id"))).catch(() => []), rows<{ rental_id: string | null; fee_cents: number | null; occurred_on: string }>(allRows(db.from("provider_movements").select("rental_id,fee_cents,occurred_on").gt("fee_cents", 0).order("id"))).catch(() => [])]);
    return { possession: possession.map<Possession>((p) => ({ vehicleId: p.vehicle_id, rentalId: p.rental_id, fromAt: p.from_at, toAt: p.to_at })), fees };
  }, { possession: [] as Possession[], fees: [] as { rental_id: string | null; fee_cents: number | null; occurred_on: string }[] });
  const action = useAction();
  const from = range.from ?? "2000-01-01", to = range.to ?? today;
  const list = useMemo(() => {
    const vehicleOf = new Map(data!.rentals.map((r) => [r.id, r.vehicleId]));
    return marginRows(data!, from, to, { possessions: query.data?.possession, assumptions: { usefulMonths: Math.max(1, Number(months) || 1), residualPercent: Math.min(100, Math.max(0, Number(residual) || 0)) }, fees: (query.data?.fees ?? []).filter((f) => f.occurred_on >= from && f.occurred_on <= to && f.rental_id && vehicleOf.has(f.rental_id)).map((f) => ({ vehicleId: vehicleOf.get(f.rental_id!)!, cents: f.fee_cents ?? 0 })) }).sort((a, b) => b.marginCents - a.marginCents);
  }, [data, from, to, query.data, months, residual]);
  const sum = (f: (r: (typeof list)[number]) => number) => list.reduce((n, r) => n + f(r), 0), fleetDays = sum((r) => r.fleetDays), rented = sum((r) => r.rentedDays);
  const chosen = list.find((r) => r.vehicle.id === sim.vehicle) ?? list[0], span = Math.max(chosen?.fleetDays ?? 0, 1), monthly = (c: number) => Math.round((c / span) * 30.4375);
  const daily = sim.daily ? parseCents(sim.daily) : Math.round((chosen?.vehicle.dailyRate ?? 0) * 100), num = (v: string) => Number(v.replace(",", ".")) || 0;
  const s = priceSimulation({ monthlyCostCents: monthly((chosen?.costCents ?? 0) + (chosen?.feeCents ?? 0)), monthlyDepreciationCents: monthly(chosen?.depreciationCents ?? 0), variablePerDayCents: Math.round(num(sim.variable) * 100), feePercent: num(sim.fee), occupancyPercent: num(sim.occupancy), targetMarginPercent: num(sim.margin), currentDailyCents: Number.isNaN(daily) ? 0 : daily, discountPercent: num(sim.discount) });
  const edit = (v: FleetVehicle) => action.open({
    title: `Dados de custo · ${v.plate}`, description: "Sem o valor de compra o cenário de perda de valor não é calculado.",
    initial: { buy: v.purchaseValue ? String(v.purchaseValue).replace(".", ",") : "", in: v.inServiceOn ?? v.purchaseDate ?? "", residual: v.residualValue != null ? String(v.residualValue).replace(".", ",") : "", months: v.usefulMonths ? String(v.usefulMonths) : "", sold: v.soldOn ?? "", soldValue: v.soldValue != null ? String(v.soldValue).replace(".", ",") : "" },
    fields: [{ name: "buy", label: "Valor de compra (R$)", type: "money" }, { name: "in", label: "Entrou na frota em", type: "date" }, { name: "residual", label: "Valor esperado na venda (R$)", type: "money" }, { name: "months", label: "Tempo na frota (meses)", type: "number", min: 1, max: 240 }, { name: "sold", label: "Vendido em", type: "date" }, { name: "soldValue", label: "Vendido por (R$)", type: "money" }],
    run: async (x) => { const m = (t: string) => (t ? parseCents(t) / 100 : undefined); if (!(await update("vehicles", v.id, { purchaseValue: m(x.buy), inServiceOn: x.in || undefined, residualValue: m(x.residual), usefulMonths: x.months ? Number(x.months) : undefined, soldOn: x.sold || undefined, soldValue: m(x.soldValue) }))) throw new Error("Não foi possível salvar. Confira os valores e tente de novo."); },
  });

  return (
    <ModulePage module="margins" tour="margins" query={query} actions={<Button variant="outline" onClick={() => downloadCSV(`margem-${from}-${to}.csv`, ["Placa", "Veículo", "Dias na frota", "Dias alugados", "Dias na oficina", "Dias parados", "Uso %", "Recebido", "Custos", "Tarifas", "Margem de caixa", "Margem por dia alugado", "Perda de valor (cenário)", "Faltam dados"], list.map((r) => [r.vehicle.plate, r.vehicle.name, r.fleetDays, r.rentedDays, r.workshopDays, r.idleDays, r.rate ?? "", r.incomeCents / 100, r.costCents / 100, r.feeCents / 100, r.marginCents / 100, r.perDayCents == null ? "" : r.perDayCents / 100, r.depreciationCents == null ? "" : r.depreciationCents / 100, r.missing.join(", ")]))}><Download /> Exportar</Button>}>
      <DateRangeFilter range={range} today={today} onChange={setRange} />
      <Card className="mb-5 grid gap-px overflow-hidden bg-line sm:grid-cols-4">
        {[["Uso da frota", pct(fleetDays ? Math.round((rented / fleetDays) * 1000) / 10 : null), `${Math.round(rented)} de ${Math.round(fleetDays)} dias de carro na frota`], ["Dias parados", String(Math.round(sum((r) => r.idleDays))), `${Math.round(sum((r) => r.workshopDays))} dias em oficina, fora desta conta`], ["Margem de caixa", brl(sum((r) => r.marginCents)), "recebido menos custos e tarifas do veículo"], ["Depois da perda de valor", brl(sum((r) => r.marginCents - (r.depreciationCents ?? 0))), `${list.filter((r) => r.depreciationCents == null).length} veículo(s) sem valor de compra`]].map(([l, v, h]) => <div key={l} className="bg-panel p-4"><p className="text-sm text-muted">{l}</p><p className="mt-1 font-display text-xl font-semibold tabular-nums">{v}</p><p className="mt-1 text-xs text-muted">{h}</p></div>)}
      </Card>

      <Section title="Por veículo" description="Uso medido pelo tempo real com o cliente. Dois registros do mesmo período contam uma vez." tour="margins-table">
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[60rem] text-sm">
            <thead className="border-b border-line text-left text-xs text-muted"><tr>{["Veículo", "Alugado", "Oficina", "Parado", "Uso", "Recebido", "Custos", "Margem", "Por dia alugado", "Perda de valor", ""].map((h, i) => <th key={i} className={cn("px-3 py-3 font-semibold", i > 0 && "text-right")}>{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">
              {list.map((r) => (
                <tr key={r.vehicle.id}>
                  <td className="px-3 py-2.5"><span className="block font-mono font-semibold">{r.vehicle.plate}</span><span className="block text-xs text-muted">{r.vehicle.name}</span>{r.missing.length > 0 && <span className="block text-xs text-amber-300">Falta: {r.missing.join(", ")}</span>}</td>
                  {[`${r.rentedDays} d`, `${r.workshopDays} d`, `${r.idleDays} d`, pct(r.rate), brl(r.incomeCents), brl(r.costCents + r.feeCents)].map((x, i) => <td key={i} className="px-3 py-2.5 text-right tabular-nums">{x}</td>)}
                  <td className={cn("px-3 py-2.5 text-right font-semibold tabular-nums", r.marginCents < 0 && "text-red-300")}>{brl(r.marginCents)}</td><td className="px-3 py-2.5 text-right tabular-nums">{brl(r.perDayCents)}</td><td className="px-3 py-2.5 text-right tabular-nums text-muted">{brl(r.depreciationCents)}</td>
                  <td className="px-3 py-2.5 text-right"><Button size="icon" variant="ghost" aria-label={`Editar custos de ${r.vehicle.plate}`} onClick={() => edit(r.vehicle)}><Pencil /></Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <details className="mt-3 text-sm text-muted"><summary className="cursor-pointer font-semibold text-zinc-200">Premissas da perda de valor</summary>
          <div className="mt-3 grid max-w-lg gap-4 sm:grid-cols-2"><Field label="Tempo na frota (meses)" htmlFor="mg-months"><Input id="mg-months" type="number" min={1} value={months} onChange={(e) => setMonths(e.target.value)} /></Field><Field label="Valor na venda (% da compra)" htmlFor="mg-res"><Input id="mg-res" type="number" min={0} max={100} value={residual} onChange={(e) => setResidual(e.target.value)} /></Field></div>
          <p className="mt-3">Cálculo: (compra − valor na venda) ÷ meses, pelos dias do período. É um cenário, não dinheiro que saiu. Dados do próprio veículo têm prioridade.</p></details>
      </Section>

      <Section title="Simular preço" description="Nada é publicado: a tarifa só muda se você alterar no cadastro ou em Cotações." tour="margins-price">
        <Card className="grid gap-6 p-4 lg:grid-cols-[1fr_20rem]">
          <div className="grid content-start gap-4 sm:grid-cols-3">
            <Field label="Veículo" htmlFor="sim-v" className="sm:col-span-2"><select id="sim-v" className="h-10 w-full rounded-xl border border-line bg-surface px-3 text-sm" value={chosen?.vehicle.id ?? ""} onChange={(e) => setSim({ ...sim, vehicle: e.target.value, daily: "" })}>{list.map((r) => <option key={r.vehicle.id} value={r.vehicle.id}>{r.vehicle.plate} · {r.vehicle.name}</option>)}</select></Field>
            {([["daily", "Diária praticada (R$)", (daily / 100 || 0).toFixed(2).replace(".", ",")], ["discount", "Desconto (%)", ""], ["occupancy", "Dias alugados no mês (%)", ""], ["fee", "Tarifa de recebimento (%)", ""], ["margin", "Margem desejada (%)", ""], ["variable", "Custo por dia alugado (R$)", ""]] as const).map(([k, l, ph]) => <Field key={k} label={l} htmlFor={`sim-${k}`}><Input id={`sim-${k}`} inputMode="decimal" value={sim[k]} placeholder={ph} onChange={(e) => setSim({ ...sim, [k]: e.target.value })} /></Field>)}
          </div>
          <div className="space-y-3 rounded-xl border border-line p-4 text-sm" aria-live="polite"><dl className="space-y-3">
            {[["Preço com desconto", brl(s.offerCents)], ["Preço mínimo (sem prejuízo)", brl(s.breakEvenCents)], ["Preço com a margem desejada", brl(s.targetCents)], ["Resultado do mês", brl(s.monthlyResultCents)], ["Uso mínimo neste preço", pct(s.minOccupancyPercent)]].map(([k, v]) => <div key={k} className="flex justify-between gap-3"><dt className="text-muted">{k}</dt><dd className="font-semibold tabular-nums">{v}</dd></div>)}</dl>
            <p className={cn("rounded-lg px-3 py-2", s.belowMinimum ? "bg-red-400/10 text-red-200" : "bg-emerald-400/10 text-emerald-200")}>{s.belowMinimum ? "Abaixo do preço mínimo com estas premissas." : "Cobre os custos com estas premissas."}</p>
            <p className="text-xs text-muted">Fórmula: (custos do mês + perda de valor) ÷ {s.rentedDays} dias alugados + custo por dia, dividido pelo que sobra após tarifa e margem. Custos médios do período filtrado.{chosen?.depreciationCents == null && " Falta o valor de compra: a perda de valor entra como zero."}</p>
          </div>
        </Card>
      </Section>
      {action.dialog}
    </ModulePage>
  );
}

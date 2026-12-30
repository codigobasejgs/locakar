"use client";

import { Download, Lock } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ModulePage, Section, State, ItemList, brl, rows, rpc, useAction, useModuleQuery, when, rpcRows } from "@/components/modules/kit";
import { useUnits } from "@/components/modules/use-units";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select } from "@/components/ui/form";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import { useOrganization } from "@/hooks/use-organization";
import { allRows } from "@/lib/all-rows";
import { CLOSING_CATEGORY, closingFile, type ClosingRow } from "@/lib/books";
import { formatDate, lastMonths, monthLabel, todaySP } from "@/lib/utils";

interface Period { id: string; month: string; layout: string; totals: { lines: number; cents: number; adjustments: number; estimated: number; byCategory: Record<string, number>; byUnit: Record<string, number> }; sha256: string; status: string; validated_name: string | null; validated_at: string | null; closed_at: string }

export default function ClosingPage() {
  const { data } = useAdminData();
  const { clientById, vehicleById } = useLookups();
  const { org } = useOrganization();
  const units = useUnits();
  const today = todaySP(), options = lastMonths(13, today).reverse(), [month, setMonth] = useState(options[1]);
  const day = `${month}-01`;
  const query = useModuleQuery(async (db) => {
    const [periods, centers, map] = await Promise.all([rows<Period>(db.from("closing_periods").select("*").order("month", { ascending: false })), rows<{ id: string; code: string; name: string }>(db.from("cost_centers").select("id,code,name")).catch(() => []), rows<{ category: string; account: string }>(db.from("account_map").select("category,account"))]);
    const period = periods.find((p) => p.month === day);
    const lines: ClosingRow[] = [];
    if (period) lines.push(...(await rows<ClosingRow>(allRows(db.from("closing_lines").select("*").eq("period_id", period.id).order("id")))));
    else lines.push(...(await rpcRows<ClosingRow>("closing_preview", { p_month: day })));
    return { periods, centers, map, lines };
  }, { periods: [], centers: [], map: [{ category: "rent", account: "3.1.01" }], lines: data!.rentals.slice(0, 6).flatMap((r) => r.receipts.filter((x) => x.paid).slice(0, 1).map<ClosingRow>((x) => ({ event_key: x.id, category: "rent", on_date: x.dueDate, cents: Math.round(x.amount * 100), unit_id: "u1", cost_center_id: null, vehicle_id: r.vehicleId, rental_id: r.id, client_id: r.clientId, label: "Parcela da locação (exemplo)", adjustment: false, estimated: false }))) } as { periods: Period[]; centers: { id: string; code: string; name: string }[]; map: { category: string; account: string }[]; lines: ClosingRow[] }, day);
  const action = useAction(query.reload);
  const { periods, centers, map, lines } = query.data ?? { periods: [], centers: [], map: [], lines: [] }, period = periods.find((p) => p.month === day), account = (c: string) => map.find((m) => m.category === c)?.account ?? "";
  const group = (key: (l: ClosingRow) => string) => [...lines.reduce((m, l) => m.set(key(l), (m.get(key(l)) ?? 0) + l.cents), new Map<string, number>())].sort((a, b) => a[0].localeCompare(b[0])), total = lines.reduce((n, l) => n + l.cents, 0), byUnit = group((l) => l.unit_id ?? ""), adjustments = lines.filter((l) => l.adjustment), estimated = lines.filter((l) => l.estimated), unmapped = [...new Set(lines.map((l) => l.category))].filter((c) => !account(c));
  const finished = today >= `${options[0]}-01` && month < options[0];
  const download = () => {
    if (!period) return;
    const text = closingFile({ month: day, layout: period.layout, sha256: period.sha256, org: org?.legal_name || org?.name || "", document: org?.document ?? "" }, lines, { unit: (id) => (id ? units.name(id) : ""), center: (id) => centers.find((c) => c.id === id)?.code ?? "", plate: (id) => (id ? (vehicleById.get(id)?.plate ?? "") : ""), doc: (id) => (id ? (clientById.get(id)?.cpf ?? "") : ""), account });
    const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
    Object.assign(document.createElement("a"), { href: url, download: `fechamento-${month}-${period.layout}.csv` }).click(); URL.revokeObjectURL(url); toast.success("Arquivo gerado.");
  };

  return (
    <ModulePage module="closing" tour="closing" query={{ ...query, loading: query.loading || query.stale }} actions={<>
      <Select aria-label="Mês" value={month} onChange={(e) => setMonth(e.target.value)} options={options.map((m) => ({ value: m, label: monthLabel(m) }))} className="w-44" />
      {query.stale ? null : period ? <Button onClick={download}><Download /> Arquivo do contador</Button> : <Button data-tour="closing-new" disabled={!finished} title={finished ? undefined : "O mês ainda não terminou"} onClick={() => action.open({ title: `Fechar ${monthLabel(month)}`, submit: "Fechar mês", success: "Mês fechado.", description: `${lines.length} lançamento(s), ${brl(total)}. Depois de fechado o mês não muda: alterações entram como ajuste no mês seguinte.${estimated.length ? ` Há ${estimated.length} data(s) estimada(s).` : ""}`, run: () => rpc("close_month", { p_month: day }) })}><Lock /> Fechar mês</Button>}
    </>}>
      <p className="mb-4 flex flex-wrap items-center gap-2 text-sm"><State map={{ c: ["Fechado", "success"], v: ["Conferido pelo contador", "brand"], o: ["Prévia: ainda pode mudar", "warning"] }} value={period ? (period.status === "validated" ? "v" : "c") : "o"} />{period && <span className="text-muted">em {when(period.closed_at)} · controle <code className="break-all">{period.sha256.slice(0, 16)}</code>{period.validated_name && ` · ${period.validated_name}`}</span>}{period?.status === "closed" && <Button size="sm" variant="ghost" onClick={() => action.open({ title: "Registrar conferência", submit: "Registrar", fields: [{ name: "name", label: "Contador ou responsável", required: true, wide: true }], run: (v) => rpc("closing_admin", { p_action: "validate", p: { id: period.id, name: v.name } }) })}>Registrar conferência do contador</Button>}</p>
      {(adjustments.length > 0 || estimated.length > 0 || unmapped.length > 0) && <ul className="mb-5 space-y-2 text-sm">{adjustments.length > 0 && <li className="rounded-xl border border-sky-400/25 bg-sky-400/[0.06] px-4 py-2">{adjustments.length} ajuste(s) de meses já fechados, somando {brl(adjustments.reduce((n, l) => n + l.cents, 0))}.</li>}{estimated.length > 0 && <li className="rounded-xl border border-amber-400/25 bg-amber-400/[0.06] px-4 py-2">{estimated.length} recebimento(s) sem data de pagamento: usamos o vencimento. Corrija em Pagamentos antes de fechar.</li>}{unmapped.length > 0 && <li className="rounded-xl border border-line px-4 py-2">Sem conta contábil: {unmapped.map((c) => CLOSING_CATEGORY[c]).join(", ")}.</li>}</ul>}
      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="Por natureza" className="mt-0"><ItemList empty={{ title: "Nenhum lançamento no mês" }} items={group((l) => l.category).map(([c, v]) => ({ id: c, title: CLOSING_CATEGORY[c] ?? c, detail: account(c) ? `Conta ${account(c)}` : "Conta não informada", value: brl(v), actions: <Button size="sm" variant="ghost" onClick={() => action.open({ title: `Conta de ${CLOSING_CATEGORY[c]}`, initial: { account: account(c) }, fields: [{ name: "account", label: "Conta no plano do contador", required: true, wide: true }], run: (x) => rpc("closing_admin", { p_action: "map", p: { category: c, account: x.account } }) })}>Conta</Button> }))} /></Section>
        <Section title="Por unidade" description={byUnit.reduce((n, [, v]) => n + v, 0) === total ? `Soma das unidades = consolidado: ${brl(total)}` : "Diferença entre unidades e consolidado: avise o suporte"} className="mt-0"><ItemList empty={{ title: "Nenhum lançamento no mês" }} items={byUnit.map(([u, v]) => ({ id: u || "sem", title: u ? units.name(u) : "Sem unidade", value: brl(v) }))} /></Section>
      </div>
      <Section title="Lançamentos" tour="closing-lines"><Card className="max-h-[32rem] overflow-auto"><table className="w-full min-w-[44rem] text-sm"><thead className="sticky top-0 bg-panel text-left text-xs text-muted"><tr>{["Data", "Natureza", "Histórico", "Placa", "Unidade", "Valor"].map((h) => <th key={h} className="px-3 py-2.5 last:text-right">{h}</th>)}</tr></thead><tbody className="divide-y divide-line">{lines.slice(0, 500).map((l) => <tr key={`${l.event_key}${l.category}`}><td className="px-3 py-2 tabular-nums">{formatDate(l.on_date)}</td><td className="px-3 py-2">{CLOSING_CATEGORY[l.category]}</td><td className="px-3 py-2">{l.label}{l.adjustment && <span className="text-sky-300"> · ajuste</span>}{l.estimated && <span className="text-amber-300"> · data estimada</span>}</td><td className="px-3 py-2 font-mono text-xs">{l.vehicle_id ? vehicleById.get(l.vehicle_id)?.plate : "—"}</td><td className="px-3 py-2">{l.unit_id ? units.name(l.unit_id) : "—"}</td><td className="px-3 py-2 text-right tabular-nums">{brl(l.cents)}</td></tr>)}</tbody></table></Card>{lines.length > 500 && <p className="mt-2 text-xs text-muted">Mostrando 500 de {lines.length}. O arquivo traz todos.</p>}</Section>
      {action.dialog}
    </ModulePage>
  );
}

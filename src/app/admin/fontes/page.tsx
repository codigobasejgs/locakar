"use client";

import { FileUp, Search } from "lucide-react";
import { useState } from "react";
import { ItemList, ModulePage, Section, rows, rpc, useAction, useModule, useModuleQuery, when } from "@/components/modules/kit";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { useOrganization } from "@/hooks/use-organization";
import { readFuelSeries } from "@/lib/books";
import { moduleSetting } from "@/lib/modules";
import type { SourceResult } from "@/lib/server/public-sources";
import { readSheet } from "@/lib/sheet";
import { isSupabaseEnabled } from "@/lib/supabase/env";
import { formatDate, todaySP } from "@/lib/utils";

interface Fuel { week: string; state: string; city: string; product: string; unit: string; average: number; samples: number | null; file_name: string; imported_at: string }
const UFS = "AC AL AM AP BA CE DF ES GO MA MG MS MT PA PB PE PI PR RJ RN RO RR RS SC SE SP TO".split(" ").map((v) => ({ value: v, label: v }));
const TOGGLES = [["municipios", "Municípios (BrasilAPI/IBGE)"], ["feriados", "Feriados nacionais (BrasilAPI)"], ["anp", "Preço médio de combustível (ANP)"]] as const;

function Lookup({ title, source, input, note }: { title: string; source: "municipios" | "feriados"; input: (v: string, set: (s: string) => void) => React.ReactNode; note: string }) {
  const [param, setParam] = useState(source === "feriados" ? todaySP().slice(0, 4) : ""), [busy, setBusy] = useState(false), [error, setError] = useState(""), [out, setOut] = useState<SourceResult | null>(null), [filter, setFilter] = useState("");
  const ask = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setError("");
    try {
      if (!isSupabaseEnabled) { setOut({ source: "Exemplo", url: "", fetchedAt: new Date().toISOString(), stale: false, items: source === "feriados" ? [{ name: "Confraternização mundial", date: `${param}-01-01` }] : [{ name: "CAMPINAS", code: "3509502" }] }); }
      else { const r = await fetch(`/api/public-sources?source=${source}&param=${encodeURIComponent(param)}`), j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error ?? "A consulta falhou. Preencha manualmente."); setOut(j); }
    } catch (err) { setOut(null); setError((err as Error).message); }
    setBusy(false);
  };
  const items = (out?.items ?? []).filter((i) => i.name.toLowerCase().includes(filter.toLowerCase()));
  return (
    <Card className="p-4">
      <h2 className="font-semibold">{title}</h2>
      <form onSubmit={ask} className="mt-3 flex items-end gap-2"><div className="flex-1">{input(param, setParam)}</div><Button type="submit" disabled={busy || !param}><Search /> {busy ? "Consultando…" : "Consultar"}</Button></form>
      {error && <p role="alert" className="mt-3 text-sm text-amber-300">{error}</p>}
      {out && <div className="mt-3 text-sm">
        <p className="text-muted">{out.items.length} resultado(s) · {out.source}, consultado em {when(out.fetchedAt)}{out.stale && " · fonte fora do ar: este é o último dado guardado"}</p>
        {out.items.length > 20 && <Input aria-label="Filtrar" placeholder="Filtrar" value={filter} onChange={(e) => setFilter(e.target.value)} className="mt-2" />}
        <ul className="mt-2 max-h-56 overflow-auto rounded-xl border border-line p-3">{items.slice(0, 300).map((i) => <li key={`${i.name}${i.code ?? i.date}`} className="py-0.5">{i.date && <span className="mr-2 tabular-nums text-muted">{formatDate(i.date)}</span>}{i.name}</li>)}</ul>
      </div>}
      <p className="mt-3 text-xs text-muted">{note}</p>
    </Card>
  );
}

export default function SourcesPage() {
  const { modules, reload } = useOrganization();
  const { allowed } = useModule("public_sources");
  const on = (k: string) => moduleSetting(modules, "public_sources", k, true);
  const query = useModuleQuery<Fuel[]>((db) => rows(db.from("fuel_prices").select("*").order("week", { ascending: false }).order("product").limit(300)), [{ week: "2026-12-14", state: "SP", city: "CAMPINAS", product: "GASOLINA COMUM", unit: "R$/l", average: 6.12, samples: 20, file_name: "exemplo.csv", imported_at: new Date().toISOString() }]);
  const action = useAction(query.reload);
  const [product, setProduct] = useState("");
  const list = (query.data ?? []).filter((f) => !product || f.product === product), latest = query.data?.[0]?.week, old = latest && (Date.parse(todaySP()) - Date.parse(latest)) / 864e5 > 30;

  return (
    <ModulePage module="public_sources" tour="sources" query={query} actions={allowed("settings") && <Button variant="outline" onClick={() => action.open({ title: "Ligar ou desligar fontes", initial: Object.fromEntries(TOGGLES.map(([k]) => [k, on(k) ? "1" : ""])), fields: TOGGLES.map(([name, label]) => ({ name, label, type: "checkbox" as const })), run: async (v) => { await rpc("save_module_settings", { p_module: "public_sources", p_settings: Object.fromEntries(TOGGLES.map(([k]) => [k, v[k] === "1"])) }); await reload(); } })}>Fontes ligadas</Button>}>
      <div className="grid gap-4 lg:grid-cols-2" data-tour="sources-lookup">
        {on("municipios") && <Lookup title="Municípios" source="municipios" input={(v, set) => <Field label="UF" htmlFor="src-uf"><Select id="src-uf" value={v} onChange={(e) => set(e.target.value)} options={UFS} placeholder="Escolha" /></Field>} note="O endereço por CEP continua no cadastro de clientes. Se a fonte falhar, digite a cidade normalmente." />}
        {on("feriados") && <Lookup title="Feriados nacionais" source="feriados" input={(v, set) => <Field label="Ano" htmlFor="src-ano"><Input id="src-ano" inputMode="numeric" pattern="20[0-9]{2}" value={v} onChange={(e) => set(e.target.value)} /></Field>} note="Só feriados nacionais. Não use para contar prazo jurídico: confira o calendário do tribunal e os feriados locais." />}
      </div>
      {on("anp") && <Section title="Combustível" description="Média de revenda da ANP. É referência: nenhuma cobrança usa este valor sozinha." tour="sources-fuel" action={<div className="flex flex-wrap gap-2"><Select aria-label="Produto" value={product} onChange={(e) => setProduct(e.target.value)} options={[...new Set((query.data ?? []).map((f) => f.product))].map((p) => ({ value: p, label: p }))} placeholder="Todos" className="w-52" />{allowed("operate") && <Button variant="outline" onClick={() => action.open({ title: "Importar série da ANP", submit: "Importar", description: "Baixe a planilha semanal em gov.br/anp (Preços, Levantamento de preços) e envie aqui em CSV ou XLSX. Importar de novo só atualiza o que mudou.", fields: [{ name: "file", label: "Planilha", type: "file", accept: ".csv,.xlsx", required: true }, { name: "uf", label: "Só este estado", hint: "Como aparece na planilha. Em branco: todos" }], run: async (v, files) => { const f = files.file!, s = readFuelSeries(await readSheet(f.name, new Uint8Array(await f.arrayBuffer()))), lines = v.uf ? s.lines.filter((l) => l.state.toUpperCase() === v.uf.trim().toUpperCase()) : s.lines; if (!lines.length) throw new Error("Nenhuma linha com preço para este filtro."); if (lines.length > 5000) throw new Error("São muitas linhas: filtre por estado."); await rpc("import_fuel_prices", { p_file: f.name, p_rows: lines }); } })}><FileUp /> Importar planilha</Button>}</div>}>
        {old && <p className="mb-3 rounded-xl border border-amber-400/25 bg-amber-400/[0.06] px-4 py-2 text-sm">Última semana importada: {formatDate(latest)}. Os valores podem estar defasados.</p>}
        <ItemList empty={{ title: "Nenhum preço importado", description: "Sem dados para a sua cidade, use o preço da nota de abastecimento." }} items={list.slice(0, 60).map((f) => ({ id: `${f.week}${f.state}${f.city}${f.product}`, title: f.product, detail: `${f.city ? `${f.city}, ` : ""}${f.state} · semana de ${formatDate(f.week)} · ${f.samples ? `média simples de ${f.samples} posto(s)` : "média informada pela ANP"} · arquivo ${f.file_name}`, value: `${Number(f.average).toLocaleString("pt-BR", { style: "currency", currency: "BRL", minimumFractionDigits: 3 })} (${f.unit})` }))} />
      </Section>}
      {action.dialog}
    </ModulePage>
  );
}

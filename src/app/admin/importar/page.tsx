"use client";

import { Download, FileSpreadsheet, Undo2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ItemList, ModulePage, Section, State, fileSha256, rows, rpc, useAction, useModuleQuery, when } from "@/components/modules/kit";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/form";
import { useAdminData } from "@/hooks/use-admin-data";
import { allRows } from "@/lib/all-rows";
import { IMPORT_KINDS, previewRows, suggestMapping, templateCSV, type ImportKind } from "@/lib/importer";
import { readSheet } from "@/lib/sheet";
import { normalizeDoc } from "@/lib/utils";

interface Batch { id: string; kind: ImportKind; file_name: string; status: string; created_count: number; skipped_count: number; error_count: number; created_at: string }
interface Line { id: number; line: number; result: string; message: string | null }
const STATUS = { applied: ["Importado", "success"], reverted: ["Desfeito", "neutral"], partially_reverted: ["Desfeito em parte", "warning"] } as const;
const RESULT = { created: ["Criado", "success"], duplicate: ["Já existia", "info"], error: ["Erro", "danger"], reverted: ["Desfeito", "neutral"], kept: ["Mantido", "warning"] } as const;

export default function ImportPage() {
  const { data, refresh } = useAdminData();
  const [kind, setKind] = useState<ImportKind>("vehicles");
  const [sheet, setSheet] = useState<{ name: string; hash: string; header: string[]; rows: string[][] } | null>(null);
  const [mapping, setMapping] = useState<Record<string, number>>({});
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState<{ batch: string; lines: Line[] } | null>(null);
  const query = useModuleQuery<Batch[]>((db) => rows(db.from("import_batches").select("*").order("created_at", { ascending: false }).limit(30)), []);
  const action = useAction(() => { query.reload(); void refresh("vehicles", "clients", "rentals"); });

  const existing = useMemo(() => ({ plates: new Set(data!.vehicles.map((v) => v.plate.toUpperCase())), docs: new Set(data!.clients.map((c) => normalizeDoc(c.cpf))) }), [data]);
  const preview = useMemo(() => (sheet ? previewRows(kind, sheet.rows, mapping, existing) : []), [sheet, kind, mapping, existing]);
  const good = preview.filter((r) => !r.errors.length && !r.duplicate), bad = preview.filter((r) => r.errors.length), dup = preview.filter((r) => r.duplicate);
  const fields = IMPORT_KINDS[kind].fields;

  const load = async (file: File | undefined, k = kind) => {
    if (!file) return;
    setReading(true);
    try {
      const table = await readSheet(file.name, new Uint8Array(await file.arrayBuffer()));
      if (table.length < 2) throw new Error("A planilha precisa ter o cabeçalho e pelo menos uma linha.");
      setSheet({ name: file.name, hash: await fileSha256(file), header: table[0], rows: table.slice(1) });
      setMapping(suggestMapping(k, table[0]));
    } catch (e) {
      toast.error((e as Error).message);
    }
    setReading(false);
  };
  const template = () => {
    const url = URL.createObjectURL(new Blob([templateCSV(kind)], { type: "text/csv;charset=utf-8" }));
    Object.assign(document.createElement("a"), { href: url, download: `modelo-${kind}.csv` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const apply = async () => {
    if (!sheet || busy) return;
    setBusy(true);
    try {
      const id = await rpc<string>("apply_import", { p_kind: kind, p_file: sheet.name, p_hash: sheet.hash, p_rows: good.map((r) => ({ line: r.line, ...r.data })) });
      toast.success("Importação concluída. Confira o resultado abaixo.");
      setSheet(null);
      query.reload();
      void refresh("vehicles", "clients", "rentals");
      await showLines(id);
    } catch (e) {
      toast.error((e as Error).message);
    }
    setBusy(false);
  };
  const showLines = async (batch: string) => {
    const { getSupabase } = await import("@/lib/supabase/client");
    setDetail({ batch, lines: await rows<Line>(allRows(getSupabase().from("import_rows").select("id,line,result,message").eq("batch_id", batch).order("line").order("id"))) });
  };

  return (
    <ModulePage module="importer" tour="importer" query={query}>
      <Section title="1. Escolha o que importar" description="Comece por veículos e clientes; depois contratos e saldos." tour="importer-choose">
        <Card className="grid gap-4 p-4 sm:grid-cols-[14rem_1fr_auto] sm:items-end">
          <Field label="Tipo de dado" htmlFor="imp-kind">
            <Select id="imp-kind" value={kind} onChange={(e) => { setKind(e.target.value as ImportKind); setSheet(null); }} options={Object.entries(IMPORT_KINDS).map(([value, k]) => ({ value, label: k.label }))} />
          </Field>
          <Field label="Planilha CSV ou XLSX" htmlFor="imp-file" hint="Até 10 MB. O arquivo é lido neste aparelho; fórmulas não são executadas.">
            <Input id="imp-file" key={`${kind}-${sheet ? 1 : 0}`} type="file" accept=".csv,.xlsx,text/csv" disabled={reading} onChange={(e) => load(e.target.files?.[0])} />
          </Field>
          <Button variant="outline" onClick={template}><Download /> Baixar modelo</Button>
        </Card>
      </Section>

      {sheet && (
        <>
          <Section title="2. Confira as colunas" description={`${sheet.name} · ${sheet.rows.length} linha(s). Troque a coluna se a sugestão estiver errada.`}>
            <Card className="grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-4">
              {fields.map((f) => (
                <Field key={f.key} label={f.label} htmlFor={`map-${f.key}`} required={f.required}>
                  <Select id={`map-${f.key}`} value={String(mapping[f.key] ?? "")} placeholder="Não importar" onChange={(e) => setMapping((m) => ({ ...m, [f.key]: e.target.value === "" ? -1 : Number(e.target.value) }))} options={sheet.header.map((h, i) => ({ value: String(i), label: h || `Coluna ${i + 1}` }))} />
                </Field>
              ))}
            </Card>
          </Section>
          <Section title="3. Revise antes de gravar" action={<Button disabled={!good.length || busy} onClick={apply}><FileSpreadsheet /> {busy ? "Importando…" : `Importar ${good.length} linha(s)`}</Button>}>
            <div className="mb-3 flex flex-wrap gap-2" aria-live="polite"><Badge tone="success">{good.length} prontas</Badge><Badge tone="info">{dup.length} repetidas, serão puladas</Badge><Badge tone={bad.length ? "danger" : "neutral"}>{bad.length} com erro, não entram</Badge></div>
            <Card className="max-h-[28rem] overflow-auto">
              <table className="w-full min-w-[40rem] text-left text-sm">
                <thead className="sticky top-0 bg-panel text-xs text-muted"><tr><th className="px-3 py-2">Linha</th>{fields.slice(0, 5).map((f) => <th key={f.key} className="px-3 py-2">{f.label}</th>)}<th className="px-3 py-2">Situação</th></tr></thead>
                <tbody className="divide-y divide-line">
                  {[...bad, ...dup, ...good].slice(0, 200).map((r) => (
                    <tr key={r.line}>
                      <td className="px-3 py-2 tabular-nums">{r.line}</td>
                      {fields.slice(0, 5).map((f) => <td key={f.key} className="max-w-48 truncate px-3 py-2">{String(r.data[f.key] ?? "—")}</td>)}
                      <td className="px-3 py-2">{r.errors.length ? <span className="text-red-300">{r.errors.join("; ")}</span> : r.duplicate ? <span className="text-sky-300">{r.duplicate}</span> : "Pronta"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
            {preview.length > 200 && <p className="mt-2 text-xs text-muted">Mostrando 200 de {preview.length} linhas, com os erros primeiro.</p>}
          </Section>
        </>
      )}

      <Section title="Importações feitas" tour="importer-batches">
        <ItemList empty={{ title: "Nenhuma importação ainda", description: "Baixe o modelo, preencha e envie." }} items={(query.data ?? []).map((b) => ({
          id: b.id, title: `${IMPORT_KINDS[b.kind].label} · ${b.file_name}`, detail: `${when(b.created_at)} · ${b.created_count} criados, ${b.skipped_count} já existiam, ${b.error_count} com erro`, state: <State map={STATUS as never} value={b.status} />,
          actions: <>
            <Button size="sm" variant="ghost" onClick={() => showLines(b.id).catch((e) => toast.error(e.message))}>Ver linhas</Button>
            {b.status === "applied" && b.created_count > 0 && <Button size="sm" variant="outline" onClick={() => action.open({ title: "Desfazer importação", danger: true, submit: "Desfazer", success: "Importação desfeita. Veja as linhas mantidas.", description: "Só sai o que este arquivo criou e ninguém alterou nem usou depois. O restante fica e aparece como Mantido.", run: () => rpc("revert_import", { p_batch: b.id }) })}><Undo2 /> Desfazer</Button>}
          </>,
          extra: detail?.batch === b.id && (
            <ul className="mt-3 max-h-64 space-y-1 overflow-auto rounded-xl border border-line p-3 text-sm">
              {detail.lines.map((l) => <li key={l.id} className="flex flex-wrap items-center gap-2"><span className="tabular-nums text-muted">Linha {l.line}</span><State map={RESULT as never} value={l.result} />{l.message && <span>{l.message}</span>}</li>)}
            </ul>
          ),
        }))} />
      </Section>
      {action.dialog}
    </ModulePage>
  );
}

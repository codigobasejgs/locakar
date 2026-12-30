"use client";

import { FileUp } from "lucide-react";
import { useState } from "react";
import { ItemList, ModulePage, Section, State, brl, rows, rpc, useAction, useModuleQuery } from "@/components/modules/kit";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select } from "@/components/ui/form";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import { allRows } from "@/lib/all-rows";
import { STATEMENT_PROVIDERS, readStatement } from "@/lib/books";
import type { Tone } from "@/lib/constants";
import { cents, receiptBalance } from "@/lib/finance";
import { readSheet } from "@/lib/sheet";
import { formatDate, todaySP } from "@/lib/utils";

interface Movement { id: string; provider: string; external_id: string; kind: string; gross_cents: number; fee_cents: number | null; net_cents: number | null; occurred_on: string; payer: string | null; description: string | null; source: string; status: string; reason: string | null; diff_cents: number | null; rental_id: string | null; receipt_id: string | null; note: string | null }
const STATUS: Record<string, [string, Tone]> = { pending: ["Sem vínculo", "warning"], diverged: ["Diferença", "danger"], excess: ["Pago a mais", "danger"], matched: ["Conferido", "success"], ignored: ["Ignorado", "neutral"] };
const KIND: Record<string, string> = { payment: "Recebimento", refund: "Estorno", chargeback: "Contestação no cartão", chargeback_reversal: "Contestação revertida", fee: "Tarifa" };
const sample = (o: Partial<Movement>): Movement => ({ id: "1", provider: "asaas", external_id: "pay_exemplo", kind: "payment", gross_cents: 65000, fee_cents: 199, net_cents: 64801, occurred_on: todaySP(), payer: "Cliente (exemplo)", description: null, source: "webhook", status: "matched", reason: null, diff_cents: null, rental_id: null, receipt_id: null, note: null, ...o });

export default function ReconciliationPage() {
  const { data, refresh } = useAdminData();
  const { clientName, vehicleById } = useLookups();
  const [filter, setFilter] = useState("open");
  const [result, setResult] = useState<{ created: number; duplicates: number; errors: { line: number; message: string }[] } | null>(null);
  const query = useModuleQuery<Movement[]>((db) => rows(allRows(db.from("provider_movements").select("*").order("occurred_on", { ascending: false }).order("id"))), [sample({}), sample({ id: "2", provider: "pix", external_id: "E2E-exemplo", status: "pending", fee_cents: null, net_cents: null, reason: null }), sample({ id: "3", external_id: "pay_2", status: "diverged", diff_cents: -1300, reason: "Valor do provedor diferente do registrado." })]);
  const action = useAction(() => { query.reload(); void refresh("rentals"); });
  const list = query.data ?? [], open = list.filter((m) => ["pending", "diverged", "excess"].includes(m.status)), shown = filter === "open" ? open : filter ? list.filter((m) => m.status === filter) : list;
  const matched = list.filter((m) => m.status === "matched" && m.kind === "payment"), sum = (f: (m: Movement) => number) => matched.reduce((n, m) => n + f(m), 0), noFee = matched.filter((m) => m.fee_cents == null).length;
  const receipts = data!.rentals.flatMap((r) => r.receipts.filter((x) => !x.cancelled).map((x) => ({ r, x })));
  const label = ({ r, x }: (typeof receipts)[number]) => `${clientName(r.clientId)} · ${vehicleById.get(r.vehicleId)?.plate ?? "—"} · vence ${formatDate(x.dueDate)} · ${x.paid ? "paga" : `aberto ${brl(cents(receiptBalance(x)))}`}`;
  /** Primeiro as parcelas com o mesmo valor em aberto; depois as mais próximas da data. */
  const candidates = (m: Movement) => receipts.filter(({ x }) => (m.kind === "payment" ? !x.paid : x.paid)).sort((a, b) => Number(cents(receiptBalance(b.x)) === m.gross_cents) - Number(cents(receiptBalance(a.x)) === m.gross_cents) || Math.abs(Date.parse(a.x.dueDate) - Date.parse(m.occurred_on)) - Math.abs(Date.parse(b.x.dueDate) - Date.parse(m.occurred_on))).slice(0, 200).map((c) => ({ value: `${c.r.id}|${c.x.id}`, label: label(c) }));
  const resolve = (m: Movement, a: "settle" | "refund" | "link" | "ignore") => action.open({
    title: { settle: "Dar baixa com este recebimento", refund: "Registrar o estorno na parcela", link: "Marcar como conferido", ignore: "Ignorar lançamento" }[a], submit: { settle: "Dar baixa", refund: "Registrar estorno", link: "Conferido", ignore: "Ignorar" }[a], danger: a === "ignore",
    description: { settle: `${brl(m.gross_cents)} em ${formatDate(m.occurred_on)}. Valor menor que a parcela fica como pagamento parcial.`, refund: "A saída entra no caixa na data do estorno e a parcela volta a ficar em aberto.", link: "Use quando a diferença está explicada. A parcela não muda.", ignore: "O lançamento sai da fila e o motivo fica guardado." }[a],
    initial: { target: m.rental_id && m.receipt_id ? `${m.rental_id}|${m.receipt_id}` : "" },
    fields: [...(a === "ignore" ? [] : [{ name: "target", label: "Parcela", type: "select" as const, required: true, wide: true, options: m.rental_id && m.receipt_id && !candidates(m).some((c) => c.value === `${m.rental_id}|${m.receipt_id}`) ? [...receipts.filter(({ r, x }) => r.id === m.rental_id && x.id === m.receipt_id).map((c) => ({ value: `${c.r.id}|${c.x.id}`, label: label(c) })), ...candidates(m)] : candidates(m) }]), { name: "note", label: a === "settle" || a === "refund" ? "Observação" : "Motivo", type: "textarea" as const, required: a === "ignore" || a === "link" }],
    run: (v) => { const [rental, receipt] = (v.target ?? "").split("|"); return rpc("resolve_movement", { p_id: m.id, p_action: a, p_rental: rental || null, p_receipt: receipt || null, p_note: v.note || null }); },
  });
  const upload = () => action.open({
    title: "Importar extrato", submit: "Conferir e importar", success: "Extrato lido. Veja o resultado.", description: "Baixe o extrato no provedor ou no banco em CSV ou XLSX. Linhas repetidas não duplicam; só completam tarifa e valor líquido.",
    fields: [{ name: "provider", label: "Origem", type: "select", required: true, options: STATEMENT_PROVIDERS }, { name: "file", label: "Arquivo", type: "file", accept: ".csv,.xlsx", required: true }],
    run: async (v, files) => {
      const file = files.file; if (!file) throw new Error("Escolha o arquivo.");
      const read = readStatement(await readSheet(file.name, new Uint8Array(await file.arrayBuffer())));
      if (read.missing.length) throw new Error(`Não encontrei as colunas: ${read.missing.join(", ")}. Confira o cabeçalho do arquivo.`);
      if (!read.lines.length) throw new Error("Nenhum recebimento ou estorno encontrado no arquivo.");
      const r = await rpc<{ created: number; duplicates: number; errors: { line: number; message: string }[] }>("import_movements", { p_provider: v.provider, p_rows: read.lines });
      setResult({ ...r, errors: [...read.errors, ...r.errors] });
    },
  });

  return (
    <ModulePage module="reconciliation" tour="reconciliation" query={query} actions={<Button data-tour="reconciliation-new" onClick={upload}><FileUp /> Importar extrato</Button>}>
      <Card className="mb-5 grid gap-px overflow-hidden bg-line sm:grid-cols-4">
        {[["Conferido, bruto", brl(sum((m) => m.gross_cents)), `${matched.length} recebimento(s)`], ["Tarifas", brl(sum((m) => m.fee_cents ?? 0)), noFee ? `${noFee} sem tarifa informada` : "todas informadas"], ["Líquido", brl(sum((m) => m.net_cents ?? m.gross_cents)), noFee ? "parcial: faltam tarifas" : "bruto menos tarifas"], ["Para resolver", String(open.length), "sem vínculo, diferença ou pago a mais"]].map(([l, v, h]) => <div key={l} className="bg-panel p-4"><p className="text-sm text-muted">{l}</p><p className="mt-1 font-display text-xl font-semibold tabular-nums">{v}</p><p className="mt-1 text-xs text-muted">{h}</p></div>)}
      </Card>
      {result && <Card className="mb-5 p-4 text-sm" aria-live="polite"><p className="font-semibold">{result.created} novos, {result.duplicates} já existiam, {result.errors.length} linha(s) não usadas</p>{result.errors.length > 0 && <ul className="mt-2 max-h-40 list-disc overflow-auto pl-5 text-muted">{result.errors.map((e, i) => <li key={i}>Linha {e.line}: {e.message}</li>)}</ul>}</Card>}
      <Section title="Lançamentos" description="Só recebimentos de locação. A mensalidade da Frota Easy não aparece aqui." tour="reconciliation-list" action={<Select aria-label="Situação" value={filter} onChange={(e) => setFilter(e.target.value)} options={[{ value: "open", label: "Para resolver" }, ...Object.entries(STATUS).map(([value, [l]]) => ({ value, label: l }))]} placeholder="Todos" className="w-48" />}>
        <ItemList empty={{ title: filter === "open" ? "Tudo conferido" : "Nenhum lançamento", description: "Pagamentos confirmados pelos provedores entram sozinhos. Para Pix de chave fixa, importe o extrato do banco." }} items={shown.map((m) => {
          const target = receipts.find(({ r, x }) => r.id === m.rental_id && x.id === m.receipt_id);
          return {
            id: m.id, title: `${KIND[m.kind]} · ${STATEMENT_PROVIDERS.find((p) => p.value === m.provider)?.label}`, detail: <>{formatDate(m.occurred_on)} · {m.external_id}{m.payer && ` · ${m.payer}`}{target && <span className="block">{label(target)}</span>}{m.reason && m.status !== "matched" && <span className="block text-amber-300">{m.reason}{m.diff_cents ? ` Diferença de ${brl(m.diff_cents)}.` : ""}</span>}{m.note && <span className="block">Observação: {m.note}</span>}</>,
            value: `${["refund", "chargeback"].includes(m.kind) ? "− " : ""}${brl(m.gross_cents)}`, state: <State map={STATUS} value={m.status} />,
            actions: ["pending", "diverged", "excess"].includes(m.status) && <>{m.kind === "payment" && m.status !== "excess" && <Button size="sm" onClick={() => resolve(m, "settle")}>Dar baixa</Button>}{["refund", "chargeback"].includes(m.kind) && <Button size="sm" onClick={() => resolve(m, "refund")}>Registrar estorno</Button>}{m.rental_id && <Button size="sm" variant="outline" onClick={() => resolve(m, "link")}>Está certo</Button>}<Button size="sm" variant="ghost" onClick={() => resolve(m, "ignore")}>Ignorar</Button></>,
          };
        })} />
      </Section>
      {action.dialog}
    </ModulePage>
  );
}

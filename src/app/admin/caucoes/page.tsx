"use client";

import { ArrowDownToLine, ArrowUpFromLine, Scale } from "lucide-react";
import { useMemo, useState } from "react";
import { ItemList, ModulePage, Section, State, brl, parseCents, rows, rpc, useAction, useModule, useModuleQuery } from "@/components/modules/kit";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select } from "@/components/ui/form";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import { allRows } from "@/lib/all-rows";
import type { Tone } from "@/lib/constants";
import { cents } from "@/lib/finance";
import { formatDate, todaySP } from "@/lib/utils";

interface Entry { id: string; rental_id: string; kind: string; cents: number; status: string; method: string | null; ref: string | null; reason: string | null; contest_text: string | null; resolution: string | null; occurred_on: string }
const KIND: Record<string, string> = { received: "Recebida", refund: "Devolvida", adjust: "Ajuste", preauth: "Garantia no cartão", preauth_release: "Garantia liberada", withhold: "Retenção" };
const STATUS: Record<string, [string, Tone]> = { proposed: ["Proposta", "warning"], contested: ["Contestada", "danger"], approved: ["Aprovada", "success"], rejected: ["Não retida", "neutral"], done: ["Lançada", "neutral"] };

/** Mesma conta de public.deposit_totals. */
function totals(entries: Entry[]) {
  const sum = (f: (e: Entry) => boolean) => entries.filter(f).reduce((n, e) => n + e.cents, 0), received = sum((e) => e.kind === "received"), refunded = sum((e) => e.kind === "refund"), withheld = sum((e) => e.kind === "withhold" && e.status === "approved"), adjusted = sum((e) => e.kind === "adjust"), pending = sum((e) => e.kind === "withhold" && ["proposed", "contested"].includes(e.status));
  const balance = received + adjusted - refunded - withheld;
  return { received, refunded, withheld, pending, balance, refundable: balance - pending, preauth: sum((e) => e.kind === "preauth") - sum((e) => e.kind === "preauth_release") };
}

export default function DepositsPage() {
  const { data } = useAdminData();
  const { clientName, vehicleLabel } = useLookups();
  const { allowed } = useModule("deposits");
  const sampleId = data!.rentals[0]?.id ?? "";
  const query = useModuleQuery<Entry[]>((db) => rows(allRows(db.from("deposit_entries").select("*").order("occurred_on").order("created_at").order("id"))), [
    { id: "1", rental_id: sampleId, kind: "received", cents: 100000, status: "done", method: "Pix", ref: "E2E-1", reason: null, contest_text: null, resolution: null, occurred_on: todaySP() },
    { id: "2", rental_id: sampleId, kind: "withhold", cents: 18000, status: "contested", method: null, ref: null, reason: "Risco na porta direita", contest_text: "O risco já existia na entrega.", resolution: null, occurred_on: todaySP() },
  ]);
  const action = useAction(query.reload);
  const [picked, setPicked] = useState("");
  const byRental = useMemo(() => (query.data ?? []).reduce((m, e) => m.set(e.rental_id, [...(m.get(e.rental_id) ?? []), e]), new Map<string, Entry[]>()), [query.data]);
  const rental = picked || [...byRental.keys()][0] || "", entries = byRental.get(rental) ?? [], t = totals(entries), planned = cents(data!.rentals.find((r) => r.id === rental)?.deposit);
  const options = data!.rentals.filter((r) => r.status !== "cancelled" || byRental.has(r.id)).map((r) => ({ value: r.id, label: `${clientName(r.clientId)} · ${vehicleLabel(r.vehicleId)}${byRental.has(r.id) ? ` · saldo ${brl(totals(byRental.get(r.id)!).balance)}` : ""}` }));
  const move = (kind: string, title: string, extra: { description: string; reason?: boolean; submit: string; initial?: string }) => action.open({
    title, submit: extra.submit, description: extra.description, initial: { value: extra.initial ?? "", date: todaySP() },
    fields: [{ name: "value", label: "Valor (R$)", type: "money", required: true }, { name: "date", label: "Data", type: "date", required: true }, ...(kind === "withhold" ? [] : [{ name: "method", label: "Forma" }, { name: "ref", label: "Comprovante ou identificação", required: true, hint: "Impede lançar o mesmo comprovante duas vezes" }]), ...(extra.reason ? [{ name: "reason", label: "Motivo", type: "textarea" as const, required: true }] : [])],
    run: async (v) => { if (v.ref && entries.some((e) => e.kind === kind && e.ref === v.ref.trim())) throw new Error("Este comprovante já está no extrato."); await rpc("deposit_move", { p_rental: rental, p_kind: kind, p_cents: parseCents(v.value), p: { date: v.date, method: v.method, ref: v.ref, reason: v.reason } }); },
  });
  const decide = (e: Entry, a: string, title: string, submit: string) => action.open({ title, submit, danger: a === "reject", fields: [{ name: "text", label: "Justificativa", type: "textarea", required: true }], run: (v) => rpc("deposit_decide", { p_id: e.id, p_action: a, p_text: v.text }) });
  const waiting = (query.data ?? []).filter((e) => e.kind === "withhold" && ["proposed", "contested"].includes(e.status));

  return (
    <ModulePage module="deposits" tour="deposits" query={query}>
      {waiting.length > 0 && <Section title="Aguardando decisão"><ItemList empty={{ title: "" }} items={waiting.map((e) => ({ id: e.id, title: `${clientName(data!.rentals.find((r) => r.id === e.rental_id)?.clientId)} · ${e.reason}`, detail: e.contest_text ? `Contestação: ${e.contest_text}` : "Sem contestação", value: brl(e.cents), state: <State map={STATUS} value={e.status} />, actions: <Button size="sm" variant="outline" onClick={() => setPicked(e.rental_id)}>Abrir extrato</Button> }))} /></Section>}
      <Section title="Extrato da caução" tour="deposits-statement">
        <Select aria-label="Locação" value={rental} onChange={(e) => setPicked(e.target.value)} options={options} placeholder="Escolha a locação" className="mb-4 max-w-2xl" />
        {rental && <>
          <Card className="mb-4 grid gap-px overflow-hidden bg-line sm:grid-cols-4">
            {[["Recebido", brl(t.received), planned && planned !== t.received ? `Combinado: ${brl(planned)}` : "dinheiro que entrou"], ["Retido", brl(t.withheld), t.pending ? `${brl(t.pending)} em análise` : "aprovado"], ["Devolvido", brl(t.refunded), "já pago ao locatário"], ["A devolver", brl(t.refundable), t.preauth ? `Garantia no cartão: ${brl(t.preauth)} (não é dinheiro)` : "disponível agora"]].map(([label, value, hint]) => <div key={label as string} className="bg-panel p-4"><p className="text-sm text-muted">{label}</p><p className="mt-1 font-display text-xl font-semibold tabular-nums">{value}</p><p className="mt-1 text-xs text-muted">{hint}</p></div>)}
          </Card>
          <div className="mb-4 flex flex-wrap gap-2">
            {allowed("finance") && <Button onClick={() => move("received", "Registrar caução recebida", { submit: "Registrar", description: "Só registre dinheiro conferido no banco ou no caixa.", initial: planned > t.received ? ((planned - t.received) / 100).toFixed(2).replace(".", ",") : "" })}><ArrowDownToLine /> Recebida</Button>}
            {allowed("finance") && <Button variant="outline" disabled={t.refundable <= 0} onClick={() => move("refund", "Registrar devolução", { submit: "Registrar devolução", description: `Máximo agora: ${brl(t.refundable)}. O sistema não faz a transferência: registre o que já foi pago.`, initial: (t.refundable / 100).toFixed(2).replace(".", ",") })}><ArrowUpFromLine /> Devolução</Button>}
            {allowed("operate") && <Button variant="outline" disabled={t.refundable <= 0} onClick={() => move("withhold", "Propor retenção", { submit: "Propor", reason: true, description: "O locatário vê a proposta no aplicativo e pode contestar. Nada é retido sem aprovação." })}><Scale /> Propor retenção</Button>}
            {allowed("finance") && <Button variant="ghost" onClick={() => move("preauth", "Garantia no cartão", { submit: "Registrar", description: "Pré-autorização é limite reservado, não dinheiro. Não entra no saldo." })}>Garantia no cartão</Button>}
            {allowed("finance") && t.preauth > 0 && <Button variant="ghost" onClick={() => move("preauth_release", "Liberar garantia", { submit: "Liberar", description: "Registre depois de liberar na operadora." })}>Liberar garantia</Button>}
          </div>
          <ItemList empty={{ title: "Nenhum movimento", description: planned ? `Há ${brl(planned)} combinados na locação. Isso só vira saldo quando o dinheiro for registrado.` : "Registre o recebimento para começar o extrato." }} items={entries.map((e) => ({
            id: e.id, title: KIND[e.kind], detail: <>{formatDate(e.occurred_on)}{[e.method, e.ref, e.reason].filter(Boolean).map((x) => ` · ${x}`)}{e.contest_text && <span className="block text-amber-300">Contestação: {e.contest_text}</span>}{e.resolution && <span className="block whitespace-pre-line">Decisão: {e.resolution}</span>}</>,
            value: `${["refund", "withhold"].includes(e.kind) ? "− " : ""}${brl(e.cents)}`, state: e.kind === "withhold" ? <State map={STATUS} value={e.status} /> : undefined,
            actions: e.kind === "withhold" && <>
              {e.status === "proposed" && allowed("operate") && <Button size="sm" variant="ghost" onClick={() => action.open({ title: "Registrar contestação do locatário", submit: "Registrar", fields: [{ name: "text", label: "O que o locatário disse", type: "textarea", required: true }], run: (v) => rpc("deposit_contest", { p_id: e.id, p_text: v.text }) })}>Contestar</Button>}
              {e.status === "contested" && allowed("finance") && <Button size="sm" onClick={() => decide(e, "answer_contest", "Responder contestação", "Responder")}>Responder</Button>}
              {e.status === "proposed" && allowed("finance") && <Button size="sm" onClick={() => decide(e, "approve", "Aprovar retenção", "Reter")}>Aprovar</Button>}
              {["proposed", "contested"].includes(e.status) && allowed("finance") && <Button size="sm" variant="ghost" onClick={() => decide(e, "reject", "Não reter", "Não reter")}>Não reter</Button>}
            </>,
          }))} />
        </>}
      </Section>
      {action.dialog}
    </ModulePage>
  );
}

"use client";

import { Repeat } from "lucide-react";
import { ItemList, ModulePage, Section, State, brl, hoursFromNow, parseCents, rows, rpc, useAction, useModuleQuery, when } from "@/components/modules/kit";
import { Button } from "@/components/ui/button";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import type { Tone } from "@/lib/constants";
import { cents, receiptBalance } from "@/lib/finance";
import { formatDate, todaySP } from "@/lib/utils";

interface Mandate { id: string; rental_id: string; client_id: string; status: string; max_cents: number; valid_until: string | null; consent_text: string; consented_at: string | null; revoked_at: string | null; revoked_by: string | null; last_error: string | null; created_at: string }
interface Charge { id: string; mandate_id: string; receipt_id: string; cents: number; charge_on: string; status: string; reason: string | null }
const STATUS: Record<string, [string, Tone]> = { pending: ["Aguardando o banco do cliente", "warning"], active: ["Autorizado", "success"], refused: ["Recusado", "danger"], revoked: ["Cancelado", "neutral"], expired: ["Vencido", "neutral"] };
const CHARGE: Record<string, [string, Tone]> = { scheduled: ["Agendada", "info"], sending: ["Enviando", "warning"], sent: ["Enviada", "info"], paid: ["Paga", "success"], failed: ["Falhou", "danger"], cancelled: ["Cancelada", "neutral"] };

export default function AutoPixPage() {
  const { data } = useAdminData();
  const { clientName, vehicleLabel } = useLookups();
  const running = data!.rentals.filter((r) => r.status === "active" || r.status === "late"), s = running[0];
  const query = useModuleQuery(async (db) => {
    const [mandates, charges] = await Promise.all([rows<Mandate>(db.from("auto_pix_mandates").select("*").order("created_at", { ascending: false })), rows<Charge>(db.from("auto_pix_charges").select("*").order("charge_on"))]);
    return { mandates, charges };
  }, { mandates: s ? [{ id: "m1", rental_id: s.id, client_id: s.clientId, status: "pending", max_cents: 70000, valid_until: null, consent_text: "Exemplo", consented_at: null, revoked_at: null, revoked_by: null, last_error: null, created_at: hoursFromNow(-2) }] : [], charges: [] } as { mandates: Mandate[]; charges: Charge[] });
  const action = useAction(query.reload);
  const { mandates, charges } = query.data ?? { mandates: [], charges: [] };
  const busy = new Set(mandates.filter((m) => ["pending", "active"].includes(m.status)).map((m) => m.rental_id));
  const rentalLabel = (id: string) => { const r = data!.rentals.find((x) => x.id === id); return r ? `${clientName(r.clientId)} · ${vehicleLabel(r.vehicleId)}` : "—"; };

  return (
    <ModulePage module="auto_pix" tour="autopix" query={query} actions={<Button data-tour="autopix-new" onClick={() => action.open({
      title: "Nova autorização", submit: "Registrar pedido", success: "Pedido registrado. Nenhuma cobrança sai antes da autorização.", description: "O cliente autoriza no banco dele. Contratos em andamento não mudam: Pix comum, link e baixa manual continuam iguais.", initial: { value: "" },
      fields: [{ name: "rental", label: "Locação", type: "select", required: true, wide: true, options: running.filter((r) => !busy.has(r.id)).map((r) => ({ value: r.id, label: rentalLabel(r.id) })) }, { name: "value", label: "Valor máximo por cobrança (R$)", type: "money", required: true }, { name: "until", label: "Válida até", type: "date", min: todaySP(), hint: "Em branco: até cancelar" }],
      run: (v) => rpc("auto_pix_request", { p_rental: v.rental, p_max_cents: parseCents(v.value), p_until: v.until || null, p_consent: `Autorizo o débito por Pix Automático das parcelas da locação ${rentalLabel(v.rental)}, até R$ ${v.value} por cobrança${v.until ? `, até ${formatDate(v.until)}` : ", até o meu cancelamento"}. Posso cancelar a qualquer momento no meu banco ou com a locadora.` }),
    })}><Repeat /> Nova autorização</Button>}>
      <Section title="Autorizações" tour="autopix-list">
        <ItemList empty={{ title: "Nenhuma autorização", description: "É opcional: só vale para o cliente que autorizar." }} items={mandates.map((m) => {
          const mine = charges.filter((c) => c.mandate_id === m.id), rental = data!.rentals.find((r) => r.id === m.rental_id), open = (rental?.receipts ?? []).filter((x) => receiptBalance(x) > 0 && !x.disputed && !mine.some((c) => c.receipt_id === x.id && c.status !== "cancelled"));
          return {
            id: m.id, title: rentalLabel(m.rental_id), detail: <>Até {brl(m.max_cents)} por cobrança · {m.valid_until ? `válida até ${formatDate(m.valid_until)}` : "sem data final"} · pedida em {when(m.created_at)}{m.revoked_at && <span className="block">Cancelada pelo(a) {m.revoked_by} em {when(m.revoked_at)}</span>}{m.last_error && <span className="block">{m.last_error}</span>}</>, state: <State map={STATUS} value={m.status} />,
            actions: ["pending", "active"].includes(m.status) && <>{m.status === "active" && <Button size="sm" disabled={!open.length} onClick={() => action.open({ title: "Agendar cobrança", submit: "Agendar", description: "Antes de enviar, o sistema confere de novo se a autorização vale e se a parcela continua em aberto.", initial: { on: todaySP() }, fields: [{ name: "receipt", label: "Parcela", type: "select", required: true, options: open.map((x) => ({ value: x.id, label: `${formatDate(x.dueDate)} · ${brl(cents(receiptBalance(x)))}` })) }, { name: "on", label: "Cobrar em", type: "date", required: true, min: todaySP() }], run: (v) => rpc("auto_pix_schedule", { p_mandate: m.id, p_receipt: v.receipt, p_on: v.on }) })}>Agendar</Button>}<Button size="sm" variant="ghost" onClick={() => action.open({ title: "Cancelar autorização", danger: true, submit: "Cancelar autorização", description: "Cobranças agendadas são canceladas na hora.", fields: [{ name: "reason", label: "Motivo", required: true, wide: true }], run: (v) => rpc("auto_pix_revoke", { p_mandate: m.id, p_reason: v.reason }) })}>Cancelar</Button></>,
            extra: mine.length > 0 && <ul className="mt-3 space-y-2 border-t border-line pt-3 text-sm">{mine.map((c) => <li key={c.id} className="flex flex-wrap items-center gap-3"><span className="tabular-nums">{formatDate(c.charge_on)}</span><span className="font-medium tabular-nums">{brl(c.cents)}</span><State map={CHARGE} value={c.status} />{c.reason && <span className="text-muted">{c.reason}</span>}</li>)}</ul>,
          };
        })} />
      </Section>
      {action.dialog}
    </ModulePage>
  );
}

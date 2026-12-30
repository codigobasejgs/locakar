"use client";

import { Copy, Plus, Tag } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ItemList, ModulePage, Section, State, brl, parseCents, rows, rpc, useAction, useModule, useModuleQuery, when, type FieldDef } from "@/components/modules/kit";
import { useUnits, zoned } from "@/components/modules/use-units";
import { Button } from "@/components/ui/button";
import { useAdminData } from "@/hooks/use-admin-data";
import { useOrganization } from "@/hooks/use-organization";
import type { Tone } from "@/lib/constants";
import { moduleSetting } from "@/lib/modules";
import { cn, formatDate } from "@/lib/utils";

interface Group { id: string; name: string; description: string | null; image: string | null; price_on_request: boolean; active: boolean; sort: number }
interface Rule { id: string; group_id: string; unit_id: string | null; min_days: number; daily_cents: number; km_per_day: number | null; extra_km_cents: number | null; valid_from: string | null; valid_to: string | null; active: boolean }
interface Extra { id: string; name: string; kind: string; charge: string; cents: number; description: string | null; active: boolean }
interface Price { days: number; group: string; dailyCents: number; baseCents: number; extrasCents: number; totalCents: number; kmPerDay: number | null; extraKmCents: number | null; extras: { name: string; total: number }[] }
interface Quote { id: string; number: number; token: string; status: string; source: string; customer_name: string; customer_phone: string; group_id: string; unit_id: string | null; start_at: string; end_at: string; version: number; price: Price | null; deposit_cents: number; deposit_paid_cents: number | null; expires_at: string | null; message: string | null; review_reason: string | null; accepted_at: string | null; reservation_id: string | null }

const STATUS: Record<string, [string, Tone]> = { requested: ["Pediu preço", "warning"], sent: ["Proposta enviada", "info"], awaiting_deposit: ["Vaga retida, falta o sinal", "warning"], accepted: ["Aceita: confirmar", "brand"], confirmed: ["Reservada", "success"], review: ["Precisa de decisão", "danger"], declined: ["Recusada", "neutral"], cancelled: ["Cancelada", "neutral"], expired: ["Vencida", "neutral"] };
const now = Date.now();
const SAMPLE: { groups: Group[]; rules: Rule[]; extras: Extra[]; quotes: Quote[] } = {
  groups: [{ id: "g1", name: "Econômico", description: "Hatch 1.0 com ar", image: null, price_on_request: false, active: true, sort: 0 }, { id: "g2", name: "Sedã", description: "Porta-malas maior", image: null, price_on_request: true, active: true, sort: 1 }],
  rules: [{ id: "r1", group_id: "g1", unit_id: null, min_days: 1, daily_cents: 12000, km_per_day: 200, extra_km_cents: 80, valid_from: null, valid_to: null, active: true }, { id: "r2", group_id: "g1", unit_id: null, min_days: 7, daily_cents: 9900, km_per_day: 200, extra_km_cents: 80, valid_from: null, valid_to: null, active: true }],
  extras: [{ id: "e1", name: "Proteção básica", kind: "protection", charge: "per_day", cents: 1500, description: null, active: true }],
  quotes: [
    { id: "q1", number: 12, token: "demo", status: "requested", source: "site", customer_name: "Marina Prado (exemplo)", customer_phone: "(19) 90000-0001", group_id: "g2", unit_id: "u1", start_at: new Date(now + 2 * 864e5).toISOString(), end_at: new Date(now + 5 * 864e5).toISOString(), version: 0, price: null, deposit_cents: 0, deposit_paid_cents: null, expires_at: null, message: "Preciso de cadeirinha.", review_reason: null, accepted_at: null, reservation_id: null },
    { id: "q2", number: 11, token: "demo", status: "awaiting_deposit", source: "site", customer_name: "Paulo Nunes (exemplo)", customer_phone: "(19) 90000-0002", group_id: "g1", unit_id: "u1", start_at: new Date(now + 864e5).toISOString(), end_at: new Date(now + 4 * 864e5).toISOString(), version: 1, price: { days: 3, group: "Econômico", dailyCents: 12000, baseCents: 36000, extrasCents: 4500, totalCents: 40500, kmPerDay: 200, extraKmCents: 80, extras: [{ name: "Proteção básica", total: 4500 }] }, deposit_cents: 20000, deposit_paid_cents: null, expires_at: new Date(now + 864e5).toISOString(), message: null, review_reason: null, accepted_at: new Date(now).toISOString(), reservation_id: null },
  ],
};
const TABS = [["quotes", "Pedidos e propostas"], ["prices", "Grupos e tarifas"], ["rules", "Regras do site"]] as const;

export default function QuotesPage() {
  const { data, refresh } = useAdminData();
  const { org, modules, reload } = useOrganization();
  const { allowed } = useModule("quotes");
  const units = useUnits();
  const [tab, setTab] = useState<(typeof TABS)[number][0]>("quotes");
  const query = useModuleQuery(async (db) => {
    const [groups, rules, extras, quotes] = await Promise.all([rows<Group>(db.from("vehicle_groups").select("*").order("sort")), rows<Rule>(db.from("rate_rules").select("*").order("min_days")), rows<Extra>(db.from("rate_extras").select("*").order("name")), rows<Quote>(db.from("quotes").select("*").order("created_at", { ascending: false }).limit(200))]);
    return { groups, rules, extras, quotes };
  }, SAMPLE);
  const action = useAction(() => { query.reload(); void refresh("vehicles", "reservations", "clients"); });
  const { groups, rules, extras, quotes } = query.data ?? { groups: [], rules: [], extras: [], quotes: [] };
  const groupName = (id: string) => groups.find((g) => g.id === id)?.name ?? "—";
  const link = (q: Quote) => `${typeof window === "undefined" ? "" : window.location.origin}/cotacao/${q.token}`;
  const statusOf = (q: Quote) => (q.status === "sent" && q.expires_at && q.expires_at < new Date().toISOString() ? "expired" : q.status);

  const act = (q: Quote, a: string, p = {}) => rpc("quote_action", { p_id: q.id, p_action: a, p });
  const priceForm = (q: Quote) => action.open({
    title: q.version ? "Refazer proposta" : "Enviar preço", submit: "Gerar proposta", success: "Proposta pronta. Copie o link e envie ao cliente.",
    description: "Deixe a diária em branco para usar a tarifa cadastrada. Cada mudança cria uma nova versão; a anterior deixa de valer.",
    initial: { daily: q.price ? (q.price.dailyCents / 100).toFixed(2).replace(".", ",") : "", deposit: q.deposit_cents ? (q.deposit_cents / 100).toFixed(2).replace(".", ",") : "", hours: "48" },
    fields: [{ name: "daily", label: "Diária (R$)", type: "money" }, { name: "deposit", label: "Sinal (R$)", type: "money", hint: "Em branco: usa o percentual das regras" }, { name: "hours", label: "Validade em horas", type: "number", min: 1, max: 720, required: true }],
    run: (v) => rpc("price_quote", { p_id: q.id, p_daily_cents: v.daily ? parseCents(v.daily) : null, p_deposit_cents: v.deposit ? parseCents(v.deposit) : null, p_valid_hours: Number(v.hours) }),
  });
  const groupForm = (g?: Group) => action.open({
    title: g ? "Editar grupo" : "Novo grupo", initial: g ? { name: g.name, description: g.description ?? "", image: g.image ?? "", request: g.price_on_request ? "1" : "", vehicles: data!.vehicles.filter((v) => v.groupId === g.id).map((v) => v.id).join("|") } : { request: "1" },
    fields: [{ name: "name", label: "Nome", required: true, maxLength: 60, placeholder: "Econômico" }, { name: "description", label: "Descrição para o cliente", maxLength: 200 }, { name: "request", label: "Preço sob consulta: o site não mostra valores deste grupo", type: "checkbox" }, { name: "vehicles", label: "Veículos do grupo", type: "checks", options: data!.vehicles.filter((v) => v.status !== "sold").map((v) => ({ value: v.id, label: `${v.plate} · ${v.name}` })) }],
    run: (v) => rpc("save_vehicle_group", { p_id: g?.id ?? null, p: { name: v.name, description: v.description, image: g?.image ?? null, priceOnRequest: v.request === "1", vehicles: v.vehicles.split("|").filter(Boolean) } }),
  });
  const ruleFields: FieldDef[] = [{ name: "groupId", label: "Grupo", type: "select", required: true, options: groups.map((g) => ({ value: g.id, label: g.name })) }, { name: "daily", label: "Diária (R$)", type: "money", required: true }, { name: "minDays", label: "A partir de quantos dias", type: "number", min: 1, required: true }, { name: "unitId", label: "Só nesta unidade", type: "select", options: units.options, placeholder: "Todas" }, { name: "km", label: "Km livres por dia", type: "number", min: 1, hint: "Em branco: livre" }, { name: "extraKm", label: "Km excedente (R$)", type: "money" }, { name: "from", label: "Vale de", type: "date" }, { name: "to", label: "Até", type: "date" }];

  return (
    <ModulePage module="quotes" tour="quotes" query={query} actions={<Button data-tour="quotes-new" onClick={() => action.open({
      title: "Nova cotação", description: "Para quem ligou ou passou na loja. O cliente recebe o mesmo link do site.", submit: "Criar cotação", initial: { start: "", end: "" },
      fields: [{ name: "name", label: "Nome do cliente", required: true }, { name: "phone", label: "WhatsApp", type: "tel", required: true }, { name: "groupId", label: "Grupo", type: "select", required: true, options: groups.filter((g) => g.active).map((g) => ({ value: g.id, label: g.name })) }, { name: "unitId", label: "Retirada em", type: "select", options: units.options, placeholder: "Loja única" }, { name: "start", label: "Retirada", type: "datetime-local", required: true }, { name: "end", label: "Devolução", type: "datetime-local", required: true }, { name: "extras", label: "Proteções e adicionais", type: "checks", options: extras.filter((e) => e.active).map((e) => ({ value: e.id, label: `${e.name} · ${brl(e.cents)}${e.charge === "per_day" ? " por dia" : ""}` })) }],
      run: (v) => rpc("staff_create_quote", { p: { name: v.name, phone: v.phone, groupId: v.groupId, unitId: v.unitId, startAt: zoned(v.start, units.tz(v.unitId)), endAt: zoned(v.end, units.tz(v.unitId)), extras: v.extras.split("|").filter(Boolean) } }),
    })}><Plus /> Nova cotação</Button>}>
      <div role="tablist" aria-label="Cotações" className="mb-5 flex gap-1 overflow-x-auto rounded-2xl border border-line bg-panel p-1">
        {TABS.map(([k, label]) => <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={cn("whitespace-nowrap rounded-xl px-4 py-2 text-sm font-semibold", tab === k ? "bg-magenta/15 text-white" : "text-muted hover:text-white")}>{label}</button>)}
      </div>

      {tab === "quotes" && <ItemList empty={{ title: "Nenhuma cotação", description: "Cadastre um grupo de veículos e divulgue o link da sua vitrine." }} items={quotes.map((q) => ({
        id: q.id, title: `Nº ${q.number} · ${q.customer_name}`,
        detail: <>{q.price?.group ?? groupName(q.group_id)} · {when(q.start_at, units.tz(q.unit_id))} a {when(q.end_at, units.tz(q.unit_id))} · {q.customer_phone}{q.message && <span className="block">“{q.message}”</span>}{q.review_reason && <span className="block text-amber-300">{q.review_reason}</span>}{q.price && <span className="block">{q.price.days} diária(s) de {brl(q.price.dailyCents)}{q.price.extras.length > 0 && ` + ${q.price.extras.map((e) => `${e.name} ${brl(e.total)}`).join(", ")}`}{q.deposit_cents > 0 && ` · sinal ${brl(q.deposit_cents)}${q.deposit_paid_cents ? " recebido" : ""}`}</span>}</>,
        value: q.price ? brl(q.price.totalCents) : "Sob consulta", state: <State map={STATUS} value={statusOf(q)} />,
        actions: <>
          {["requested", "sent"].includes(q.status) && <Button size="sm" onClick={() => priceForm(q)}><Tag /> {q.version ? "Nova versão" : "Dar preço"}</Button>}
          {q.version > 0 && <Button size="sm" variant="outline" onClick={() => navigator.clipboard.writeText(link(q)).then(() => toast.success("Link da proposta copiado."), () => toast.error("Não foi possível copiar."))}><Copy /> Copiar link</Button>}
          {["awaiting_deposit", "review"].includes(q.status) && q.deposit_cents > 0 && !q.deposit_paid_cents && allowed("finance") && <Button size="sm" onClick={() => action.open({ title: "Registrar sinal", submit: "Confirmar recebimento", success: "Sinal registrado.", description: "Confira no banco antes de confirmar. Se a vaga já tiver vencido, o sistema procura outro carro do grupo ou pede sua decisão.", initial: { value: (q.deposit_cents / 100).toFixed(2).replace(".", ",") }, fields: [{ name: "value", label: "Valor recebido (R$)", type: "money", required: true }, { name: "ref", label: "Identificação do Pix ou comprovante", required: true }], run: (v) => act(q, "deposit", { cents: parseCents(v.value), ref: v.ref }) })}>Sinal recebido</Button>}
          {["accepted", "review"].includes(q.status) && <Button size="sm" onClick={() => action.open({ title: "Confirmar reserva", submit: "Confirmar", success: "Pronto. Veja a situação da cotação.", description: "O sistema usa a vaga retida ou procura outro carro livre do grupo.", run: () => act(q, "confirm") })}>Confirmar reserva</Button>}
          {!["confirmed", "cancelled", "declined"].includes(q.status) && <Button size="sm" variant="ghost" onClick={() => action.open({ title: "Cancelar cotação", danger: true, submit: "Cancelar cotação", fields: [{ name: "reason", label: q.deposit_paid_cents ? "Como o sinal será devolvido" : "Motivo", type: "textarea", required: Boolean(q.deposit_paid_cents) }], run: (v) => act(q, "cancel", { reason: v.reason }) })}>Cancelar</Button>}
        </>,
      }))} />}

      {tab === "prices" && <>
        <Section title="Grupos de veículos" action={<Button size="sm" variant="outline" onClick={() => groupForm()}><Plus /> Novo grupo</Button>}>
          <ItemList empty={{ title: "Nenhum grupo", description: "Agrupe carros equivalentes para cotar sem prometer uma placa." }} items={groups.map((g) => ({ id: g.id, title: g.name, detail: `${g.description ?? ""} · ${data!.vehicles.filter((v) => v.groupId === g.id).length} veículo(s)`, state: <State map={{ y: ["Sob consulta", "neutral"], n: ["Preço no site", "success"] }} value={g.price_on_request ? "y" : "n"} />, actions: <Button size="sm" variant="ghost" onClick={() => groupForm(g)}>Editar</Button> }))} />
        </Section>
        <Section title="Tarifas" description="Vale a regra da unidade e, entre elas, a de maior prazo mínimo que couber no período." action={allowed("finance") && <Button size="sm" variant="outline" disabled={!groups.length} onClick={() => action.open({ title: "Nova tarifa", initial: { minDays: "1" }, fields: ruleFields, run: (v) => rpc("save_rate", { p_kind: "rule", p_id: null, p: { groupId: v.groupId, unitId: v.unitId, dailyCents: parseCents(v.daily), minDays: Number(v.minDays), kmPerDay: v.km ? Number(v.km) : null, extraKmCents: v.extraKm ? parseCents(v.extraKm) : null, validFrom: v.from, validTo: v.to } }) })}><Plus /> Nova tarifa</Button>}>
          <ItemList empty={{ title: "Nenhuma tarifa" }} items={rules.map((r) => ({ id: r.id, title: `${groupName(r.group_id)} · a partir de ${r.min_days} dia(s)`, detail: `${r.unit_id ? units.name(r.unit_id) : "Todas as unidades"} · ${r.km_per_day ? `${r.km_per_day} km por dia, excedente ${brl(r.extra_km_cents)}` : "km livre"}${r.valid_from || r.valid_to ? ` · ${formatDate(r.valid_from ?? undefined)} a ${formatDate(r.valid_to ?? undefined)}` : ""}`, value: `${brl(r.daily_cents)}/dia`, state: <State map={{ y: ["Ativa", "success"], n: ["Pausada", "neutral"] }} value={r.active ? "y" : "n"} />, actions: allowed("finance") && <Button size="sm" variant="ghost" onClick={() => action.open({ title: r.active ? "Pausar tarifa" : "Reativar tarifa", description: "Propostas já aceitas não mudam.", submit: "Confirmar", run: () => rpc("save_rate", { p_kind: "rule", p_id: r.id, p: { groupId: r.group_id, unitId: r.unit_id, dailyCents: r.daily_cents, minDays: r.min_days, kmPerDay: r.km_per_day, extraKmCents: r.extra_km_cents, validFrom: r.valid_from ?? "", validTo: r.valid_to ?? "", active: !r.active } }) })}>{r.active ? "Pausar" : "Reativar"}</Button> }))} />
        </Section>
        <Section title="Proteções e adicionais" action={allowed("finance") && <Button size="sm" variant="outline" onClick={() => action.open({ title: "Novo adicional", initial: { kind: "extra", charge: "per_day" }, fields: [{ name: "name", label: "Nome", required: true }, { name: "value", label: "Valor (R$)", type: "money", required: true }, { name: "kind", label: "Tipo", type: "select", required: true, options: [{ value: "protection", label: "Proteção" }, { value: "extra", label: "Adicional" }] }, { name: "charge", label: "Cobrança", type: "select", required: true, options: [{ value: "per_day", label: "Por dia" }, { value: "once", label: "Uma vez" }] }, { name: "description", label: "O que inclui", type: "textarea" }], run: (v) => rpc("save_rate", { p_kind: "extra", p_id: null, p: { name: v.name, cents: parseCents(v.value), kind: v.kind, charge: v.charge, description: v.description } }) })}><Plus /> Novo adicional</Button>}>
          <ItemList empty={{ title: "Nenhum adicional" }} items={extras.map((e) => ({ id: e.id, title: e.name, detail: e.kind === "protection" ? "Proteção" : "Adicional", value: `${brl(e.cents)}${e.charge === "per_day" ? "/dia" : ""}` }))} />
        </Section>
      </>}

      {tab === "rules" && <Section title="Regras do site" description="Valem para as próximas cotações." action={allowed("settings") && <Button size="sm" onClick={() => action.open({ title: "Regras do site", initial: { validHours: String(moduleSetting(modules, "quotes", "validHours", 48)), holdMinutes: String(moduleSetting(modules, "quotes", "holdMinutes", 60)), depositPercent: String(moduleSetting(modules, "quotes", "depositPercent", 0)) }, fields: [{ name: "validHours", label: "Validade da proposta (horas)", type: "number", min: 1, max: 720, required: true }, { name: "holdMinutes", label: "Vaga retida à espera do sinal (minutos)", type: "number", min: 10, max: 1440, required: true }, { name: "depositPercent", label: "Sinal (% do total)", type: "number", min: 0, max: 100, required: true, hint: "0 = sem sinal; a equipe confirma" }], run: async (v) => { await rpc("save_module_settings", { p_module: "quotes", p_settings: { validHours: Number(v.validHours), holdMinutes: Number(v.holdMinutes), depositPercent: Number(v.depositPercent) } }); await reload(); } })}>Alterar</Button>}>
        <ItemList empty={{ title: "" }} items={[
          { id: "v", title: "Validade da proposta", value: `${moduleSetting(modules, "quotes", "validHours", 48)} horas` }, { id: "h", title: "Vaga retida à espera do sinal", value: `${moduleSetting(modules, "quotes", "holdMinutes", 60)} minutos` }, { id: "d", title: "Sinal", value: `${moduleSetting(modules, "quotes", "depositPercent", 0)}%` },
          { id: "l", title: "Link da vitrine", detail: `/l/${org?.slug}/cotar`, actions: <Button size="sm" variant="outline" onClick={() => navigator.clipboard.writeText(`${window.location.origin}/l/${org?.slug}/cotar`).then(() => toast.success("Link copiado."), () => toast.error("Não foi possível copiar."))}><Copy /> Copiar</Button> },
        ]} />
      </Section>}
      {action.dialog}
    </ModulePage>
  );
}

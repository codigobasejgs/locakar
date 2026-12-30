"use client";

import { Building2, Plus, UserPlus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { ItemList, ModulePage, Section, State, rows, rpc, useAction, useModuleQuery, when } from "@/components/modules/kit";
import { useUnits } from "@/components/modules/use-units";
import { Button } from "@/components/ui/button";
import { Card, EmptyState } from "@/components/ui/card";
import { Select } from "@/components/ui/form";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import { ROUTES } from "@/lib/constants";
import { formatDate, isValidDoc, todaySP } from "@/lib/utils";

interface Contact { id: string; client_id: string; name: string; role: string; email: string | null; phone: string | null; cpf: string | null; active: boolean }
interface DriverLink { id: string; company_client_id: string; driver_client_id: string; cost_center_id: string | null; valid_from: string; valid_to: string | null }
interface Center { id: string; client_id: string | null; code: string; name: string; active: boolean }
interface Possession { id: string; vehicle_id: string; rental_id: string | null; driver_client_id: string | null; from_at: string; to_at: string | null; source: string }
const ROLE = { responsible: "Responsável", signer: "Quem assina", finance: "Financeiro" } as Record<string, string>;

export default function CompaniesPage() {
  const { data, refresh } = useAdminData();
  const { clientName, vehicleLabel, clientById } = useLookups();
  const units = useUnits();
  const companies = data!.clients.filter((c) => c.docType === "cnpj");
  const people = data!.clients.filter((c) => c.docType !== "cnpj");
  const [picked, setPicked] = useState("");
  const company = picked || companies[0]?.id || "";
  const query = useModuleQuery(async (db) => {
    const [contacts, drivers, centers, possession] = await Promise.all([rows<Contact>(db.from("client_contacts").select("*").order("name")), rows<DriverLink>(db.from("client_drivers").select("*").order("valid_from", { ascending: false })), rows<Center>(db.from("cost_centers").select("id,client_id,code,name,active").order("code")), rows<Possession>(db.from("vehicle_possession").select("id,vehicle_id,rental_id,driver_client_id,from_at,to_at,source").is("superseded_at", null).order("from_at", { ascending: false }).limit(300))]);
    return { contacts, drivers, centers, possession };
  }, { contacts: [], drivers: [], centers: [], possession: [] } as { contacts: Contact[]; drivers: DriverLink[]; centers: Center[]; possession: Possession[] });
  const action = useAction(() => { query.reload(); void refresh("rentals"); });
  const { contacts, drivers, centers, possession } = query.data ?? { contacts: [], drivers: [], centers: [], possession: [] };
  const today = todaySP(), mine = drivers.filter((d) => d.company_client_id === company), rentals = data!.rentals.filter((r) => (r.clientId === company || r.payerClientId === company) && r.status !== "cancelled");
  const centerOptions = centers.filter((c) => c.client_id === company && c.active).map((c) => ({ value: c.id, label: `${c.code} · ${c.name}` }));
  const valid = (d: DriverLink) => (d.valid_to && d.valid_to < today ? "ended" : d.valid_from > today ? "future" : "ok");
  const holder = (rentalId: string) => possession.find((p) => p.rental_id === rentalId && !p.to_at) ?? possession.find((p) => p.rental_id === rentalId);

  return (
    <ModulePage module="corporate" tour="companies" query={query} actions={<Button asChild variant="outline"><Link href={ROUTES.clients}><Building2 /> Cadastrar empresa em Clientes</Link></Button>}>
      {!company ? <Card><EmptyState title="Nenhum cliente com CNPJ" description="Cadastre a empresa em Clientes como Pessoa Jurídica. Ela passa a poder ter vários carros ao mesmo tempo." /></Card> : (
        <>
          <Select aria-label="Empresa" value={company} onChange={(e) => setPicked(e.target.value)} options={companies.map((c) => ({ value: c.id, label: c.name }))} className="mb-5 max-w-md" data-tour="companies-pick" />
          <Section title="Carros e condutores" description="Quem está com cada carro agora. A troca de condutor guarda o horário, usado em multas.">
            <ItemList empty={{ title: "Nenhuma locação desta empresa", description: "Crie a locação normalmente e escolha a empresa como cliente." }} items={rentals.map((r) => { const h = holder(r.id); return {
              id: r.id, title: vehicleLabel(r.vehicleId), detail: <>{formatDate(r.startDate)} a {r.endDate ? formatDate(r.endDate) : "em aberto"}{r.costCenterId && ` · ${centers.find((c) => c.id === r.costCenterId)?.name ?? ""}`}<span className="block">Condutor: {h?.driver_client_id ? `${clientName(h.driver_client_id)} desde ${when(h.from_at)}` : "não informado"}</span></>,
              state: <State map={{ y: ["Com condutor", "success"], n: ["Sem condutor", "warning"] }} value={h?.driver_client_id ? "y" : "n"} />,
              actions: <><Button size="sm" onClick={() => action.open({ title: "Informar condutor", submit: "Registrar", success: "Condutor registrado.", description: "Só aparecem condutores autorizados pela empresa.", initial: { at: new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16) }, fields: [{ name: "driver", label: "Condutor", type: "select", required: true, options: mine.filter((d) => valid(d) === "ok").map((d) => ({ value: d.driver_client_id, label: clientName(d.driver_client_id) })) }, { name: "at", label: "Desde", type: "datetime-local", required: true }, { name: "note", label: "Observação", wide: true }], run: (v) => rpc("assign_rental_driver", { p_rental: r.id, p_driver: v.driver, p_at: new Date(v.at).toISOString(), p_note: v.note || null }) })}>Trocar condutor</Button>
                <Button size="sm" variant="ghost" onClick={() => action.open({ title: "Pagador e centro de custo", initial: { payer: r.payerClientId ?? "", center: r.costCenterId ?? "" }, fields: [{ name: "payer", label: "Quem paga", type: "select", options: companies.map((c) => ({ value: c.id, label: c.name })), placeholder: "O próprio locatário" }, { name: "center", label: "Centro de custo", type: "select", options: centerOptions, placeholder: "Sem centro de custo" }], run: (v) => rpc("set_rental_parties", { p_rental: r.id, p_payer: v.payer || null, p_cost_center: v.center || null }) })}>Pagador</Button></>,
            }; })} />
          </Section>
          <Section title="Condutores autorizados" action={<Button size="sm" variant="outline" data-tour="companies-new" onClick={() => action.open({ title: "Autorizar condutor", initial: { from: today }, fields: [{ name: "driver", label: "Condutor", type: "select", required: true, options: people.map((c) => ({ value: c.id, label: c.name })), hint: "Cadastre a pessoa em Clientes antes" }, { name: "center", label: "Centro de custo", type: "select", options: centerOptions, placeholder: "Nenhum" }, { name: "from", label: "De", type: "date", required: true }, { name: "to", label: "Até", type: "date", hint: "Em branco: sem prazo" }], run: (v) => rpc("link_client_driver", { p_company: company, p_driver: v.driver, p_from: v.from, p_to: v.to || null, p_cost_center: v.center || null }) })}><UserPlus /> Autorizar</Button>}>
            <ItemList empty={{ title: "Nenhum condutor autorizado" }} items={mine.map((d) => ({ id: d.id, title: clientName(d.driver_client_id), detail: `${formatDate(d.valid_from)} a ${d.valid_to ? formatDate(d.valid_to) : "sem prazo"}${clientById.get(d.driver_client_id)?.cnhExpiry ? ` · CNH até ${formatDate(clientById.get(d.driver_client_id)!.cnhExpiry)}` : ""}`, state: <State map={{ ok: ["Autorizado", "success"], ended: ["Encerrado", "neutral"], future: ["Começa depois", "info"] }} value={valid(d)} />, actions: valid(d) !== "ended" && <Button size="sm" variant="ghost" onClick={() => action.open({ title: "Encerrar autorização", danger: true, submit: "Encerrar", initial: { to: today }, fields: [{ name: "to", label: "Último dia", type: "date", required: true }], run: (v) => rpc("end_client_driver", { p_id: d.id, p_to: v.to }) })}>Encerrar</Button> }))} />
          </Section>
          <div className="grid gap-x-6 lg:grid-cols-2">
            <Section title="Responsáveis na empresa" className="lg:mt-6" action={<Button size="sm" variant="outline" onClick={() => action.open({ title: "Novo responsável", initial: { role: "responsible" }, fields: [{ name: "name", label: "Nome", required: true }, { name: "role", label: "Função", type: "select", required: true, options: Object.entries(ROLE).map(([value, label]) => ({ value, label })) }, { name: "email", label: "E-mail", type: "email" }, { name: "phone", label: "Telefone", type: "tel" }, { name: "cpf", label: "CPF", hint: "Obrigatório para quem assina" }], run: async (v) => { if (v.role === "signer" && !v.cpf.trim()) throw new Error("Informe o CPF de quem assina."); if (v.cpf.trim() && !isValidDoc(v.cpf, "cpf")) throw new Error("CPF inválido."); await rpc("save_client_contact", { p_client: company, p: v }); } })}><Plus /> Adicionar</Button>}>
              <ItemList empty={{ title: "Nenhum responsável" }} items={contacts.filter((c) => c.client_id === company && c.active).map((c) => ({ id: c.id, title: c.name, detail: [ROLE[c.role], c.email, c.phone].filter(Boolean).join(" · "), actions: <Button size="sm" variant="ghost" onClick={() => action.open({ title: "Remover responsável", danger: true, submit: "Remover", run: () => rpc("save_client_contact", { p_client: company, p: { ...c, active: false } }) })}>Remover</Button> }))} />
            </Section>
            <Section title="Centros de custo" className="lg:mt-6" action={<Button size="sm" variant="outline" onClick={() => action.open({ title: "Novo centro de custo", fields: [{ name: "code", label: "Código", required: true, maxLength: 30 }, { name: "name", label: "Nome", required: true }, { name: "unitId", label: "Unidade da locadora", type: "select", options: units.options, placeholder: "Todas" }], run: (v) => rpc("save_cost_center", { p_id: null, p: { ...v, clientId: company } }) })}><Plus /> Adicionar</Button>}>
              <ItemList empty={{ title: "Nenhum centro de custo" }} items={centers.filter((c) => c.client_id === company).map((c) => ({ id: c.id, title: `${c.code} · ${c.name}` }))} />
            </Section>
          </div>
        </>
      )}
      {action.dialog}
    </ModulePage>
  );
}

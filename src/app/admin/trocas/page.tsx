"use client";

import { ArrowLeftRight, CalendarPlus, Copy, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { ItemList, ModulePage, Section, State, brl, parseCents, rows, rpc, useAction, useModuleQuery, when } from "@/components/modules/kit";
import { Button } from "@/components/ui/button";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import type { Tone } from "@/lib/constants";
import { addDays, formatDate, todaySP } from "@/lib/utils";

interface Risk { rental_id: string; vehicle_id: string; client_id: string; due_at: string; late: boolean; next_kind: string | null; next_id: string | null; next_at: string | null; minutes_free: number | null }
interface Change { id: string; rental_id: string; kind: "swap" | "extension"; status: string; token: string; from_vehicle: string; to_vehicle: string | null; new_end_date: string | null; new_end_time: string | null; charge_cents: number; reason: string; expires_at: string; answered_name: string | null; answered_at: string | null; created_at: string }
const STATUS: Record<string, [string, Tone]> = { proposed: ["Aguardando o locatário", "info"], accepted: ["Aceita: fazer a entrega", "warning"], applied: ["Concluída", "success"], refused: ["Recusada", "danger"], cancelled: ["Cancelada", "neutral"] };

export default function SwapsPage() {
  const { data, reload, refresh } = useAdminData();
  const { clientName, vehicleById, vehicleLabel } = useLookups();
  const running = data!.rentals.filter((r) => r.status === "active" || r.status === "late");
  const sampleRental = running[0];
  const query = useModuleQuery(async (db) => {
    const [risks, changes] = await Promise.all([rpc<Risk[]>("schedule_risks", { p_hours: 72 }), rows<Change>(db.from("rental_changes").select("*").order("created_at", { ascending: false }).limit(100))]);
    return { risks, changes };
  }, {
    risks: sampleRental ? [{ rental_id: sampleRental.id, vehicle_id: sampleRental.vehicleId, client_id: sampleRental.clientId, due_at: `${addDays(todaySP(), -1)}T21:00:00Z`, late: true, next_kind: "reservation", next_id: "x", next_at: `${addDays(todaySP(), 1)}T12:00:00Z`, minutes_free: 240 }] : [],
    changes: sampleRental ? [{ id: "c1", rental_id: sampleRental.id, kind: "swap" as const, status: "accepted", token: "demo", from_vehicle: sampleRental.vehicleId, to_vehicle: data!.vehicles.find((v) => v.id !== sampleRental.vehicleId)?.id ?? null, new_end_date: null, new_end_time: null, charge_cents: 0, reason: "Ar-condicionado com defeito", expires_at: `${addDays(todaySP(), 1)}T12:00:00Z`, answered_name: "Locatário (exemplo)", answered_at: `${todaySP()}T12:00:00Z`, created_at: `${todaySP()}T10:00:00Z` }] : [],
  } as { risks: Risk[]; changes: Change[] });
  const action = useAction(query.reload);
  const { risks, changes } = query.data ?? { risks: [], changes: [] };
  const link = (c: Change) => `${typeof window === "undefined" ? "" : window.location.origin}/mudanca/${c.token}`;
  const rentalOptions = running.map((r) => ({ value: r.id, label: `${vehicleById.get(r.vehicleId)?.plate ?? "—"} · ${clientName(r.clientId)}` }));

  const swap = (rentalId = "") => action.open({
    title: "Propor troca de veículo", submit: "Gerar aditivo", size: "lg", success: "Proposta criada. Envie o link ao locatário.", initial: { rentalId, hours: "24" },
    description: "O carro escolhido fica retido até a resposta. Nada muda na locação antes do aceite e da entrega.",
    fields: [{ name: "rentalId", label: "Locação", type: "select", required: true, options: rentalOptions }, { name: "toVehicle", label: "Novo veículo", type: "select", required: true, options: data!.vehicles.filter((v) => v.status === "available").map((v) => ({ value: v.id, label: `${v.plate} · ${v.name} · ${v.category}` })), hint: "A disponibilidade é conferida ao salvar" }, { name: "charge", label: "Diferença a cobrar (R$)", type: "money", hint: "Em branco: sem cobrança" }, { name: "hours", label: "Prazo para responder (horas)", type: "number", min: 1, max: 168, required: true }, { name: "reason", label: "Motivo", required: true, wide: true }, { name: "terms", label: "Texto do aditivo", type: "textarea", hint: "Em branco: usamos o texto padrão com placas, motivo e valor. Revise com o jurídico." }],
    run: (v) => { const r = running.find((x) => x.id === v.rentalId)!; return rpc("propose_rental_change", { p_rental: v.rentalId, p: { kind: "swap", toVehicle: v.toVehicle, chargeCents: v.charge ? parseCents(v.charge) : 0, reason: v.reason, validHours: Number(v.hours), terms: v.terms || `Aditivo de troca de veículo. O veículo ${vehicleLabel(r.vehicleId)} é substituído pelo veículo ${vehicleLabel(v.toVehicle)}. Motivo: ${v.reason}. Diferença: ${v.charge ? `R$ ${v.charge}` : "sem cobrança"}. As demais condições do contrato original permanecem iguais.` } }); },
  });
  const extend = (rentalId = "") => action.open({
    title: "Propor extensão", submit: "Gerar aditivo", size: "lg", success: "Proposta criada. Envie o link ao locatário.", initial: { rentalId, hours: "24" }, description: "Só passa se o carro estiver livre até a nova data.",
    fields: [{ name: "rentalId", label: "Locação", type: "select", required: true, options: rentalOptions.filter((o) => running.find((r) => r.id === o.value)?.endDate) }, { name: "endDate", label: "Nova devolução", type: "date", required: true, min: todaySP() }, { name: "endTime", label: "Hora", type: "time" }, { name: "charge", label: "Valor da extensão (R$)", type: "money", hint: "Em branco se as parcelas já seguem a agenda" }, { name: "hours", label: "Prazo para responder (horas)", type: "number", min: 1, max: 168, required: true }, { name: "reason", label: "Motivo", required: true, wide: true }],
    run: (v) => rpc("propose_rental_change", { p_rental: v.rentalId, p: { kind: "extension", endDate: v.endDate, endTime: v.endTime, chargeCents: v.charge ? parseCents(v.charge) : 0, reason: v.reason, validHours: Number(v.hours), terms: `Aditivo de prorrogação. A devolução passa para ${formatDate(v.endDate)}${v.endTime ? ` às ${v.endTime}` : ""}. Motivo: ${v.reason}. Valor: ${v.charge ? `R$ ${v.charge}` : "conforme as parcelas do contrato"}. As demais condições do contrato original permanecem iguais.` } }),
  });
  const apply = (c: Change) => action.open({
    title: c.kind === "swap" ? "Concluir a troca" : "Concluir a extensão", submit: "Concluir", success: "Locação atualizada.", description: c.kind === "swap" ? "Faça a vistoria dos dois carros antes. Posse, veículo e cobrança mudam juntos; se algo falhar, nada muda." : "A nova data entra na locação e na agenda.",
    fields: c.kind === "swap" ? [{ name: "kmIn", label: `Km do carro devolvido (${vehicleById.get(c.from_vehicle)?.plate ?? "—"})`, type: "number", min: 0, required: true }, { name: "kmOut", label: `Km do carro entregue (${vehicleById.get(c.to_vehicle ?? "")?.plate ?? "—"})`, type: "number", min: 0, required: true }, { name: "at", label: "Horário da troca", type: "datetime-local", hint: "Em branco: agora. Define quem responde por multas" }] : [],
    run: async (v) => { await rpc("apply_rental_change", { p_id: c.id, p_km_in: v.kmIn ? Number(v.kmIn) : null, p_km_out: v.kmOut ? Number(v.kmOut) : null, p_at: v.at ? new Date(v.at).toISOString() : null }); await reload("rentals", c.rental_id); await refresh("vehicles"); },
  });

  return (
    <ModulePage module="swaps" tour="swaps" query={query} actions={<><Button variant="outline" onClick={() => extend()}><CalendarPlus /> Extensão</Button><Button data-tour="swaps-new" onClick={() => swap()}><ArrowLeftRight /> Troca</Button></>}>
      <Section title="Próxima ação" description="Devoluções das próximas 72 horas que afetam outra reserva, e atrasos." tour="swaps-risks">
        <ItemList empty={{ title: "Nenhuma reserva em risco", description: "Os atrasos com cliente esperando aparecem aqui primeiro." }} items={risks.map((r) => ({
          id: r.rental_id, title: <span className="flex flex-wrap items-center gap-2">{r.late && <TriangleAlert className="size-4 text-red-400" aria-label="Atrasada" />}{vehicleLabel(r.vehicle_id)} · {clientName(r.client_id)}</span>,
          detail: <>{r.late ? "Devolução vencida em" : "Devolve em"} {when(r.due_at)}{r.next_at && <span className="block">Próximo compromisso do carro: {when(r.next_at)}{r.minutes_free != null && (r.minutes_free < 0 ? " · não sobra tempo de preparo" : ` · folga de ${Math.floor(r.minutes_free / 60)} h ${r.minutes_free % 60} min`)}</span>}</>,
          state: <State map={{ d: ["Afeta reserva", "danger"], w: ["Atrasada", "warning"] }} value={r.next_id ? "d" : "w"} />, actions: <><Button size="sm" onClick={() => swap(r.rental_id)}>Trocar carro</Button><Button size="sm" variant="outline" onClick={() => extend(r.rental_id)}>Estender</Button></>,
        }))} />
      </Section>
      <Section title="Trocas e extensões" tour="swaps-list">
        <ItemList empty={{ title: "Nenhuma proposta" }} items={changes.map((c) => ({
          id: c.id, title: c.kind === "swap" ? `${vehicleById.get(c.from_vehicle)?.plate ?? "—"} por ${vehicleById.get(c.to_vehicle ?? "")?.plate ?? "—"}` : `Extensão até ${formatDate(c.new_end_date ?? undefined)}${c.new_end_time ? ` às ${c.new_end_time}` : ""}`,
          detail: <>{clientName(data!.rentals.find((r) => r.id === c.rental_id)?.clientId)} · {c.reason}{c.answered_at ? <span className="block">Respondida por {c.answered_name} em {when(c.answered_at)}</span> : <span className="block">Responder até {when(c.expires_at)}</span>}</>, value: c.charge_cents ? brl(c.charge_cents) : undefined, state: <State map={STATUS} value={c.status} />,
          actions: <>{c.status === "proposed" && <Button size="sm" variant="outline" onClick={() => navigator.clipboard.writeText(link(c)).then(() => toast.success("Link copiado."), () => toast.error("Não foi possível copiar."))}><Copy /> Copiar link</Button>}{c.status === "accepted" && <Button size="sm" onClick={() => apply(c)}>Concluir</Button>}{["proposed", "accepted"].includes(c.status) && <Button size="sm" variant="ghost" onClick={() => action.open({ title: "Cancelar proposta", danger: true, submit: "Cancelar proposta", description: "A locação continua como está e o carro retido é liberado.", run: () => rpc("cancel_rental_change", { p_id: c.id }) })}>Cancelar</Button>}</>,
        }))} />
      </Section>
      {action.dialog}
    </ModulePage>
  );
}

"use client";

import { toast } from "sonner";
import { FormDialog } from "@/components/admin/crud-dialogs";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import { numOrUndef, numToStr, strOrUndef, type useCrud } from "@/hooks/use-crud";
import { INTEREST_LABEL, PERIOD_LABEL, advanceReceipts, billingOf, buildReceipts, closeRental, contractTypeFor, rebuildReceipts } from "@/lib/billing";
import { RentalLink } from "./rental-links";
import { releaseOpenCharges } from "./asaas-charge-dialog";
import { CONTRACT_TYPES, RENTAL_STATUS, WEEKDAYS, statusOptions, toOptions } from "@/lib/constants";
import { busyClientIds, busyVehicleIds, canRent, findConflict, isOngoing } from "@/lib/reservations";
import { formatPeriod, newId, todayISO, todaySP, docKind } from "@/lib/utils";
import type { BillingConfig, BillingPeriod, InterestPeriod, Rental, RentalStatus } from "@/types";
import { useOrganization } from "@/hooks/use-organization";
import { moduleOn } from "@/lib/modules";
import { useMemo } from "react";

export type RentalDraft = {
  clientId: string;
  vehicleId: string;
  contractType: string;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  paymentWeekday: string;
  deposit: string;
  kmStart: string;
  kmEnd: string;
  weeklyRate: string;
  status: RentalStatus;
  notes: string;
  period: BillingPeriod;
  firstDue: string;
  /** Locação antiga (grade inteira): passar a criar as parcelas uma por vez. */
  rolling: boolean;
  lateFeePercent: string;
  interestPercent: string;
  interestPeriod: InterestPeriod;
  graceDays: string;
  autoSend: boolean;
  remindDaysBefore: string;
};

export const emptyRentalDraft = (): RentalDraft => ({
  clientId: "",
  vehicleId: "",
  contractType: CONTRACT_TYPES[0],
  startDate: todayISO(),
  startTime: "09:00",
  endDate: "",
  endTime: "",
  paymentWeekday: "",
  deposit: "",
  kmStart: "",
  kmEnd: "",
  weeklyRate: "",
  status: "active",
  notes: "",
  period: "weekly",
  firstDue: todayISO(),
  rolling: true,
  lateFeePercent: "",
  interestPercent: "",
  interestPeriod: "daily",
  graceDays: "0",
  autoSend: true,
  remindDaysBefore: "1",
});

export const rentalToDraft = (r: Rental): RentalDraft => ({
  clientId: r.clientId,
  vehicleId: r.vehicleId,
  contractType: r.contractType,
  startDate: r.startDate,
  startTime: r.startTime ?? "",
  endDate: r.endDate ?? "",
  endTime: r.endTime ?? "",
  paymentWeekday: r.paymentWeekday ?? "",
  deposit: numToStr(r.deposit),
  kmStart: numToStr(r.kmStart),
  kmEnd: numToStr(r.kmEnd),
  weeklyRate: numToStr(r.billing?.amount ?? r.weeklyRate),
  status: r.status,
  notes: r.notes ?? "",
  period: r.billing?.period ?? "weekly",
  firstDue: r.billing?.firstDue ?? r.receipts[0]?.dueDate ?? r.startDate,
  rolling: Boolean(r.billing?.rolling),
  lateFeePercent: numToStr(r.billing?.lateFeePercent),
  interestPercent: numToStr(r.billing?.interestPercent),
  interestPeriod: r.billing?.interestPeriod ?? "daily",
  graceDays: String(r.billing?.graceDays ?? 0),
  autoSend: r.billing?.autoSend ?? false,
  remindDaysBefore: String(r.billing?.remindDaysBefore ?? 1),
});

type RentalCrud = ReturnType<typeof useCrud<"rentals", RentalDraft>>;

/** Formulário de locação (compartilhado entre a lista e a página de detalhes). */
export function RentalForm({ crud }: { crud: RentalCrud }) {
  const { data, update } = useAdminData();
  const { clientOptions: allClients, clientById, vehicleById } = useLookups();
  const { modules } = useOrganization();
  // Módulo Empresas ligado: a mesma empresa pagadora pode ter vários carros. Pessoa física continua com um.
  const companies = useMemo(() => new Set(moduleOn(modules, "corporate") ? [...clientById.values()].filter((c) => docKind(c.cpf) === "cnpj").map((c) => c.id) : []), [modules, clientById]);
  const { draft, bind, set } = crud;
  // Só veículos que podem ser locados agora; na edição, o veículo atual continua na lista.
  const busy = busyVehicleIds(data?.rentals ?? [], crud.editing?.id);
  // Cliente com locação em curso não aparece em nova locação; na edição, o cliente da própria locação continua.
  const busyClients = busyClientIds(data?.rentals ?? [], crud.editing?.id, companies);
  const clientOptions = allClients.filter((c) => c.value === crud.editing?.clientId || !busyClients.has(c.value));
  const vehicleOptions = (data?.vehicles ?? [])
    .filter((v) => v.id === crud.editing?.vehicleId || canRent(v, busy))
    .map((v) => ({ value: v.id, label: `${v.plate} · ${v.name}` }));
  // Sem Período final, cobra até o dono finalizar. Locação antiga só muda de modo se a equipe marcar (ou tirar a data).
  const today = todaySP(); // mesmo dia do banco
  const legacy = Boolean(crud.editing && !crud.editing.billing?.rolling);
  const rolling = draft.rolling || !draft.endDate;
  const excluded = new Set(crud.editing?.billing?.excludedDates);
  const count = draft.firstDue && draft.endDate >= draft.firstDue ? buildReceipts({ id: "p", firstDue: draft.firstDue, until: draft.endDate, amount: 0, period: draft.period }).filter((r) => !excluded.has(r.dueDate)).length : 0;
  const occupied = crud.formOpen ? data!.rentals.filter((r) => r.id !== crud.editing?.id && (isOngoing(r.status) || r.status === "pending")) : [];
  const preview = !draft.endDate
    ? "Em branco, a locação vale até você finalizar."
    : count ? `${count} parcela(s) ${PERIOD_LABEL[draft.period].toLowerCase()}(s)${rolling ? ", criadas uma por vez" : ""}` : undefined;

  const submit = async () => {
    const endDate = strOrUndef(draft.endDate);
    if (endDate && endDate < draft.startDate) return void toast.error("A data final deve ser posterior à inicial.");
    const kmStart = numOrUndef(draft.kmStart);
    const kmEnd = numOrUndef(draft.kmEnd);
    if (kmStart != null && kmEnd != null && kmEnd < kmStart) return void toast.error("KM final menor que o KM inicial.");

    const chosen = vehicleById.get(draft.vehicleId);
    if (chosen && chosen.id !== crud.editing?.vehicleId && !canRent(chosen, busyVehicleIds(data!.rentals, crud.editing?.id))) {
      return void toast.error(chosen.status === "maintenance" ? "Veículo em manutenção." : chosen.status === "sold" ? "Veículo vendido." : "Veículo já está em uma locação em curso.");
    }
    const id = crud.editing?.id ?? newId();
    const candidate = { id, vehicleId: draft.vehicleId, startDate: draft.startDate, endDate, status: draft.status };
    const conflict = findConflict(data!.rentals, candidate);
    if (conflict) {
      return void toast.error(`Veículo já locado (${formatPeriod(conflict.startDate, conflict.endDate)}). Finalize a outra locação antes.`);
    }

    if (endDate && endDate < draft.firstDue) return void toast.error("A primeira cobrança deve ser até o Período final.");
    const chosenClient = draft.clientId !== crud.editing?.clientId && busyClientIds(data!.rentals, crud.editing?.id, companies).has(draft.clientId);
    if (chosenClient) return void toast.error("Este cliente já tem uma locação em andamento.");
    const amount = Number(draft.weeklyRate) || 0;
    const billing: BillingConfig = {
      ...(excluded.size ? { excludedDates: [...excluded] } : {}),
      ...(rolling ? { rolling: true } : {}),
      period: draft.period,
      amount,
      firstDue: draft.firstDue,
      ...(endDate ? { until: endDate } : {}),
      lateFeePercent: Number(draft.lateFeePercent) || 0,
      interestPercent: Number(draft.interestPercent) || 0,
      interestPeriod: draft.interestPeriod,
      graceDays: Math.max(0, Number(draft.graceDays) || 0),
      autoSend: draft.autoSend,
      remindDaysBefore: Math.max(0, Number(draft.remindDaysBefore) || 0),
    };
    const old = crud.editing && billingOf(crud.editing);
    const scheduleChanged = old && (old.period !== billing.period || old.firstDue !== billing.firstDue || old.until !== billing.until || old.amount !== billing.amount || Boolean(old.rolling) !== rolling);
    const closing = !isOngoing(draft.status) && draft.status !== "pending";
    const receipts = !crud.editing ? advanceReceipts({ id, receipts: [], billing, endDate, status: draft.status }, today)
      : scheduleChanged && !closing ? rebuildReceipts(crud.editing, billing, today) : crud.editing.receipts;

    const draftRental: Rental = {
      id,
      updatedAt: crud.editing?.updatedAt,
      clientId: draft.clientId,
      vehicleId: draft.vehicleId,
      contractType: contractTypeFor(draft.period),
      startDate: draft.startDate,
      startTime: strOrUndef(draft.startTime),
      endDate,
      endTime: strOrUndef(draft.endTime),
      paymentWeekday: strOrUndef(draft.paymentWeekday),
      deposit: numOrUndef(draft.deposit),
      kmStart,
      kmEnd,
      // weeklyRate: mantido para relatórios antigos (valor da parcela).
      weeklyRate: amount,
      receipts,
      billing,
      status: draft.status,
      notes: strOrUndef(draft.notes),
    };
    // Finalizar pela edição faz o mesmo que o botão: fecha a data e cancela o que ainda não venceu.
    const wasOpen = crud.editing && (isOngoing(crud.editing.status) || crud.editing.status === "pending");
    const closed = closing && wasOpen ? closeRental(draftRental, today) : null;
    const ok = await crud.save(closed ? { ...draftRental, endDate: closed.endDate, receipts: closed.receipts } : draftRental);
    if (ok && closed) await releaseOpenCharges(id, closed.cancelledIds);

    // Mantém o status do veículo coerente com a locação (inclusive o carro antigo, se o veículo foi trocado).
    if (!ok) return;
    const others = data!.rentals.filter((r) => r.id !== id);
    const sync = async (vehicleId: string, ongoingHere: boolean) => {
      const v = vehicleById.get(vehicleId);
      if (!v || v.status === "sold" || v.status === "maintenance") return;
      const next = ongoingHere || busyVehicleIds(others).has(vehicleId) ? "rented" : "available";
      if (v.status !== next && (next === "rented" || v.status === "rented")) await update("vehicles", v.id, { status: next });
    };
    await sync(draft.vehicleId, isOngoing(draft.status));
    if (crud.editing && crud.editing.vehicleId !== draft.vehicleId) await sync(crud.editing.vehicleId, false);
  };

  return (
    <FormDialog
      open={crud.formOpen}
      onOpenChange={crud.setFormOpen}
      title={crud.editing ? "Editar locação" : "Nova locação"}
      onSubmit={submit}
      size="lg"
      tour="rentals-form"
    >
      <Field label="Locatário" htmlFor="f-clientId" required>
        <Select {...bind("clientId")} options={clientOptions} placeholder={clientOptions.length ? "Selecione" : "Nenhum cliente disponível"} required />
      </Field>
      <Field label="Veículo (placa)" htmlFor="f-vehicleId" required>
        <Select
          {...bind("vehicleId")}
          onChange={(e) => {
            set("vehicleId", e.target.value);
            const rate = vehicleById.get(e.target.value)?.weeklyRate;
            if (rate && !draft.weeklyRate) set("weeklyRate", String(rate));
          }}
          options={vehicleOptions}
          placeholder={vehicleOptions.length ? "Selecione" : "Nenhum veículo disponível"}
          required
        />
      </Field>
      {occupied.length > 0 && <details className="rounded-xl border border-line p-3 text-sm sm:col-span-2">
        <summary className="cursor-pointer font-medium text-brand-soft">Não encontrou o veículo ou o motorista? Ver vínculos ({occupied.length})</summary>
        <p className="my-2 text-xs text-muted">Locações ativas e atrasadas ocupam o veículo e o motorista. Pendentes impedem períodos sobrepostos. Abrir uma locação sai deste formulário sem salvar.</p>
        <div className="max-h-64 space-y-2 overflow-y-auto">{occupied.map((r) => <RentalLink key={r.id} rental={r} />)}</div>
      </details>}
      <Field label="Status" htmlFor="f-status">
        <Select {...bind("status")} options={statusOptions(RENTAL_STATUS)} />
      </Field>
      <Field label="Período inicial" htmlFor="f-startDate" required>
        <Input {...bind("startDate")} type="date" required />
      </Field>
      <Field label="Hora inicial" htmlFor="f-startTime">
        <Input {...bind("startTime")} type="time" />
      </Field>
      <Field label="Período final (opcional)" htmlFor="f-endDate" hint={preview}>
        <Input {...bind("endDate")} type="date" min={draft.startDate} />
      </Field>
      <Field label="Hora final (opcional)" htmlFor="f-endTime">
        <Input {...bind("endTime")} type="time" />
      </Field>
      <p data-tour="rentals-form-billing" className="mt-2 text-xs font-semibold uppercase tracking-wide text-muted sm:col-span-2">Cobrança</p>
      <Field label="Periodicidade" htmlFor="f-period" required>
        <Select
          id="f-period"
          value={draft.period}
          onChange={(e) => set("period", e.target.value as BillingPeriod)}
          options={(Object.keys(PERIOD_LABEL) as BillingPeriod[]).map((p) => ({ value: p, label: PERIOD_LABEL[p] }))}
        />
      </Field>
      {legacy ? (
        <Checkbox
          label="Criar as parcelas uma por vez (ao salvar, tira as futuras em aberto e deixa só a próxima)"
          checked={rolling}
          disabled={!draft.endDate}
          onChange={(e) => set("rolling", e.target.checked)}
          className="sm:col-span-2"
        />
      ) : (
        <p className="text-xs text-muted sm:col-span-2">As parcelas são criadas uma por vez: a próxima aparece quando a atual vence ou é paga, até você finalizar a locação.</p>
      )}
      <Field label={`Valor da parcela ${PERIOD_LABEL[draft.period].toLowerCase()} (R$)`} htmlFor="f-weeklyRate" required>
        <Input {...bind("weeklyRate")} type="number" min={0} step="0.01" required />
      </Field>
      <Field label="Primeira cobrança" htmlFor="f-firstDue" required>
        <Input {...bind("firstDue")} type="date" max={draft.endDate || undefined} required />
      </Field>
      <Field label="Multa por atraso (%)" htmlFor="f-lateFeePercent" hint="Cobrada uma vez, após a carência">
        <Input {...bind("lateFeePercent")} type="number" min={0} max={100} step="0.01" placeholder="Ex.: 2" />
      </Field>
      <div className="grid grid-cols-[1fr_auto] gap-2">
        <Field label="Juros por atraso (%)" htmlFor="f-interestPercent">
          <Input {...bind("interestPercent")} type="number" min={0} max={100} step="0.001" placeholder="Ex.: 0,033" />
        </Field>
        <Field label="Período" htmlFor="f-interestPeriod">
          <Select
            id="f-interestPeriod"
            value={draft.interestPeriod}
            onChange={(e) => set("interestPeriod", e.target.value as InterestPeriod)}
            options={(Object.keys(INTEREST_LABEL) as InterestPeriod[]).map((p) => ({ value: p, label: INTEREST_LABEL[p] }))}
          />
        </Field>
      </div>
      <Field label="Carência (dias)" htmlFor="f-graceDays" hint="Dias após o vencimento sem multa nem juros">
        <Input {...bind("graceDays")} type="number" min={0} max={60} />
      </Field>
      <Field label="Dia de pagamento" htmlFor="f-paymentWeekday" hint="Informativo, aparece no contrato">
        <Select {...bind("paymentWeekday")} options={toOptions(WEEKDAYS)} placeholder="Selecione" />
      </Field>
      <Checkbox
        label="Enviar a cobrança com PIX automaticamente (e-mail, WhatsApp e celular do cliente)"
        checked={draft.autoSend}
        onChange={(e) => set("autoSend", e.target.checked)}
        className="sm:col-span-2"
      />
      {draft.autoSend && (
        <Field label="Enviar quantos dias antes do vencimento" htmlFor="f-remindDaysBefore" hint="0 = só no dia. Atrasadas são lembradas todos os dias até a quitação.">
          <Input {...bind("remindDaysBefore")} type="number" min={0} max={30} />
        </Field>
      )}
      <Field label="Caução (R$)" htmlFor="f-deposit">
        <Input {...bind("deposit")} type="number" min={0} step="0.01" />
      </Field>
      <div className="grid grid-cols-2 gap-4">
        <Field label="KM inicial" htmlFor="f-kmStart">
          <Input {...bind("kmStart")} type="number" min={0} />
        </Field>
        <Field label="KM final" htmlFor="f-kmEnd">
          <Input {...bind("kmEnd")} type="number" min={0} />
        </Field>
      </div>
      <Field label="Observação" htmlFor="f-notes" className="sm:col-span-2">
        <Textarea {...bind("notes")} />
      </Field>
    </FormDialog>
  );
}

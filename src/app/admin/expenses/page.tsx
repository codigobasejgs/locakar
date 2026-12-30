"use client";

import { CalendarDays, Car, Clock, Paperclip, Plus, Receipt } from "lucide-react";
import { useState } from "react";
import { DeleteDialog, FormDialog } from "@/components/admin/crud-dialogs";
import { DataTable, type Column } from "@/components/admin/data-table";
import { PageHeader } from "@/components/admin/page-header";
import { ReceiptAttachment, openReceipt } from "@/components/admin/receipt-attachment";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, StatCard } from "@/components/ui/card";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import { numToStr, strOrUndef, useCrud } from "@/hooks/use-crud";
import { EXPENSE_CATEGORY, PAYMENT_METHODS, toOptions } from "@/lib/constants";
import { costByVehicle } from "@/lib/fleet-rules";
import { formatCurrency, formatDate, lastMonths, monthKey, monthLabel, newId, todayISO } from "@/lib/utils";
import type { Expense, ExpenseCategory } from "@/types";

type Draft = {
  date: string;
  description: string;
  vehicleId: string;
  supplier: string;
  amount: string;
  paid: boolean;
  paymentMethod: string;
  category: ExpenseCategory;
  notes: string;
  receiptPath: string;
  maintenanceId: string;
};

const empty = (): Draft => ({
  date: todayISO(),
  description: "",
  vehicleId: "",
  supplier: "",
  amount: "",
  paid: true,
  paymentMethod: "",
  category: "maintenance",
  notes: "",
  receiptPath: "",
  maintenanceId: "",
});
const toDraft = (e: Expense): Draft => ({
  date: e.date,
  description: e.description,
  vehicleId: e.vehicleId ?? "",
  supplier: e.supplier ?? "",
  amount: numToStr(e.amount),
  paid: e.paid,
  paymentMethod: e.paymentMethod ?? "",
  category: e.category,
  notes: e.notes ?? "",
  receiptPath: e.receiptPath ?? "",
  maintenanceId: e.maintenanceId ?? "",
});

const CATEGORY_OPTIONS = (Object.keys(EXPENSE_CATEGORY) as ExpenseCategory[]).map((k) => ({ value: k, label: EXPENSE_CATEGORY[k] }));

export default function ExpensesPage() {
  const { data } = useAdminData();
  const { vehicleOptions, vehicleById } = useLookups();
  const crud = useCrud("expenses", { empty, toDraft, noun: "Despesa" });
  const { draft, bind, set } = crud;
  const expenses = data!.expenses;

  const total = (list: Expense[]) => list.reduce((acc, e) => acc + e.amount, 0);
  const month = monthKey(todayISO());
  const thisMonth = total(expenses.filter((e) => monthKey(e.date) === month));
  const all = total(expenses);
  const unpaid = total(expenses.filter((e) => !e.paid));
  // Fechamento por veículo: despesas + manutenções realizadas, no mês escolhido (vazio = todo o histórico).
  const [costMonth, setCostMonth] = useState(month);
  const from = costMonth ? `${costMonth}-01` : "0000-01-01";
  const to = costMonth ? `${costMonth}-31` : "9999-12-31";
  const perVehicle = costByVehicle(data!, from, to);
  const fleetTotal = perVehicle.reduce((a, r) => a + r.total, 0);
  const byCategory = (Object.keys(EXPENSE_CATEGORY) as ExpenseCategory[])
    .map((c) => ({ c, v: total(expenses.filter((e) => e.category === c && e.date >= from && e.date <= to)) }))
    .filter((x) => x.v > 0)
    .sort((a, b) => b.v - a.v);

  const submit = () =>
    crud.save({
      id: crud.editing?.id ?? newId(),
      date: draft.date,
      description: draft.description.trim(),
      vehicleId: strOrUndef(draft.vehicleId),
      supplier: strOrUndef(draft.supplier),
      amount: Number(draft.amount),
      paid: draft.paid,
      paymentMethod: strOrUndef(draft.paymentMethod),
      category: draft.category,
      notes: strOrUndef(draft.notes),
      receiptPath: strOrUndef(draft.receiptPath),
      ...(draft.maintenanceId || crud.editing?.maintenanceId ? { maintenanceId: strOrUndef(draft.maintenanceId) } : {}),
    });

  const columns: Column<Expense>[] = [
    { key: "date", header: "Data", sortValue: (e) => e.date, cell: (e) => formatDate(e.date) },
    {
      key: "desc",
      header: "Descrição",
      sortValue: (e) => e.description,
      cell: (e) => (
        <div>
          <p className="font-medium">{e.description}</p>
          <p className="text-xs text-muted">{e.supplier ?? "—"}</p>
        </div>
      ),
    },
    { key: "plate", header: "Placa", cell: (e) => (e.vehicleId ? <span className="font-mono text-xs">{vehicleById.get(e.vehicleId)?.plate ?? "—"}</span> : <span className="text-muted">Frota</span>) },
    { key: "cat", header: "Categoria", sortValue: (e) => e.category, cell: (e) => <Badge tone={e.category === "recurring" ? "brand" : "neutral"}>{EXPENSE_CATEGORY[e.category] ?? e.category}</Badge> },
    {
      key: "receipt",
      header: "Nota",
      cell: (e) =>
        e.receiptPath ? (
          <Button size="sm" variant="ghost" onClick={() => openReceipt(e.receiptPath!)} aria-label="Ver comprovante">
            <Paperclip />
          </Button>
        ) : (
          <span className="text-muted">—</span>
        ),
    },
    { key: "method", header: "Pagamento", cell: (e) => <span className="text-muted">{e.paymentMethod ?? "—"}</span> },
    { key: "paid", header: "PG", sortValue: (e) => Number(e.paid), cell: (e) => <Badge tone={e.paid ? "success" : "warning"}>{e.paid ? "Pago" : "Pendente"}</Badge> },
    { key: "amount", header: "Valor", sortValue: (e) => e.amount, cell: (e) => <span className="font-medium tabular-nums">{formatCurrency(e.amount)}</span>, className: "text-right" },
  ];

  return (
    <>
      <PageHeader
        tour="expenses"
        title="Despesas"
        description="Gastos por veículo e da frota, com comprovante e fechamento mensal."
        actions={
          <Button data-tour="expenses-new" onClick={crud.openNew}>
            <Plus /> Nova despesa
          </Button>
        }
      />

      <div data-tour="expenses-kpis" className="mb-6 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard label="Despesas do mês" value={formatCurrency(thisMonth)} icon={CalendarDays} accent hint={monthLabel(month)} />
        <StatCard label="Total geral" value={formatCurrency(all)} icon={Receipt} hint="todo o histórico" />
        <StatCard label="A pagar" value={formatCurrency(unpaid)} icon={Clock} />
        <StatCard label="Veículos com gasto" value={perVehicle.filter((r) => r.vehicleId).length} icon={Car} hint={costMonth ? monthLabel(costMonth) : "todo o histórico"} />
      </div>

      <Card data-tour="expenses-by-vehicle" className="mb-6 p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-semibold">Gasto por veículo (despesas + manutenções realizadas)</p>
          <Select
            aria-label="Período"
            value={costMonth}
            onChange={(e) => setCostMonth(e.target.value)}
            options={[{ value: "", label: "Todo o histórico" }, ...lastMonths(12).reverse().map((m) => ({ value: m, label: monthLabel(m) }))]}
          />
        </div>
        {perVehicle.length === 0 ? (
          <p className="text-sm text-muted">Nenhum gasto no período.</p>
        ) : (
          <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-muted">
                  <tr>
                    <th className="py-1 font-medium">Veículo</th>
                    <th className="py-1 text-right font-medium">Despesas</th>
                    <th className="py-1 text-right font-medium">Manutenção</th>
                    <th className="py-1 text-right font-medium">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {perVehicle.map((r) => (
                    <tr key={r.vehicleId ?? "frota"}>
                      <td className="py-1.5 font-mono text-xs">{r.vehicleId ? (vehicleById.get(r.vehicleId)?.plate ?? "—") : <span className="font-sans text-muted">Frota (geral)</span>}</td>
                      <td className="py-1.5 text-right tabular-nums">{formatCurrency(r.expenses)}</td>
                      <td className="py-1.5 text-right tabular-nums">{formatCurrency(r.maintenance)}</td>
                      <td className="py-1.5 text-right font-medium tabular-nums">{formatCurrency(r.total)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-line-strong">
                    <td className="py-1.5 font-semibold">Total da frota</td>
                    <td colSpan={3} className="py-1.5 text-right font-semibold tabular-nums">{formatCurrency(fleetTotal)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
            <div>
              <p className="mb-1 text-xs text-muted">Despesas por categoria</p>
              <ul className="space-y-1 text-sm">
                {byCategory.map(({ c, v }) => (
                  <li key={c} className="flex justify-between gap-2">
                    <span>{EXPENSE_CATEGORY[c]}</span>
                    <span className="tabular-nums">{formatCurrency(v)}</span>
                  </li>
                ))}
                {byCategory.length === 0 && <li className="text-muted">—</li>}
              </ul>
            </div>
          </div>
        )}
      </Card>

      <DataTable
        tour="expenses"
        label="Despesas"
        rows={expenses}
        columns={columns}
        searchPlaceholder="Buscar por descrição, fornecedor ou placa"
        searchText={(e) => `${e.description} ${e.supplier ?? ""} ${e.vehicleId ? (vehicleById.get(e.vehicleId)?.plate ?? "") : ""} ${e.notes ?? ""}`}
        initialSort={{ key: "date", dir: "desc" }}
        filters={[
          { key: "cat", label: "Categoria", options: CATEGORY_OPTIONS, predicate: (e, v) => e.category === v },
          { key: "month", label: "Mês", options: lastMonths(12).reverse().map((m) => ({ value: m, label: monthLabel(m) })), predicate: (e, v) => monthKey(e.date) === v },
          {
            key: "paid",
            label: "Pagamento",
            options: [
              { value: "yes", label: "Pago" },
              { value: "no", label: "Pendente" },
            ],
            predicate: (e, v) => e.paid === (v === "yes"),
          },
        ]}
        onEdit={crud.openEdit}
        onDelete={crud.setDeleting}
      />

      <FormDialog tour="expenses-form" open={crud.formOpen} onOpenChange={crud.setFormOpen} title={crud.editing ? "Editar despesa" : "Nova despesa"} onSubmit={submit}>
        <Field label="Descrição" htmlFor="f-description" required className="sm:col-span-2">
          <Input {...bind("description")} required />
        </Field>
        <Field label="Data" htmlFor="f-date" required>
          <Input {...bind("date")} type="date" required />
        </Field>
        <Field label="Valor (R$)" htmlFor="f-amount" required>
          <Input {...bind("amount")} type="number" min={0.01} step="0.01" required />
        </Field>
        <Field label="Categoria" htmlFor="f-category">
          <Select {...bind("category")} options={CATEGORY_OPTIONS} />
        </Field>
        <Field label="Placa" htmlFor="f-vehicleId" hint="Deixe em branco para despesa da frota toda">
          <Select {...bind("vehicleId")} options={vehicleOptions} placeholder="Frota (geral)" />
        </Field>
        {(draft.category === "maintenance" || draft.maintenanceId) && (
          <Field label="Manutenção desta nota" htmlFor="f-maintenanceId" className="sm:col-span-2" hint="Ligue a nota ao serviço já registrado na Oficina: o custo conta uma vez só.">
            <Select
              {...bind("maintenanceId")}
              placeholder="Não está na Oficina"
              options={data!.maintenance
                .filter((m) => !draft.vehicleId || m.vehicleId === draft.vehicleId)
                .sort((a, b) => b.date.localeCompare(a.date))
                .slice(0, 50)
                .map((m) => ({ value: m.id, label: `${formatDate(m.date)} · ${vehicleById.get(m.vehicleId)?.plate ?? "—"} · ${m.description}${m.amount ? ` · ${formatCurrency(m.amount)}` : ""}` }))}
            />
          </Field>
        )}
        <Field label="Fornecedor" htmlFor="f-supplier">
          <Input {...bind("supplier")} />
        </Field>
        <Field label="Meio de pagamento" htmlFor="f-paymentMethod">
          <Select {...bind("paymentMethod")} options={toOptions(PAYMENT_METHODS)} placeholder="Selecione" />
        </Field>
        <div className="sm:col-span-2">
          <Checkbox label="Pago" checked={draft.paid} onChange={(e) => set("paid", e.target.checked)} />
        </div>
        <Field label="Comprovante ou nota fiscal" htmlFor="f-receipt" className="sm:col-span-2" hint="Foto ou PDF, até 10 MB. Fica privado na conta da locadora.">
          <ReceiptAttachment folder={`expenses/${crud.editing?.id ?? "novo"}`} value={draft.receiptPath || undefined} onChange={(p) => set("receiptPath", p ?? "")} />
        </Field>
        <Field label="Observação" htmlFor="f-notes" className="sm:col-span-2">
          <Textarea {...bind("notes")} />
        </Field>
      </FormDialog>

      <DeleteDialog open={!!crud.deleting} onCancel={() => crud.setDeleting(null)} onConfirm={crud.confirmDelete} what={`a despesa "${crud.deleting?.description ?? ""}"`} />
    </>
  );
}

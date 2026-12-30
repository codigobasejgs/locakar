"use client";

import { Hand, ListTodo, Undo2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useOrganization } from "@/hooks/use-organization";
import { moduleOn } from "@/lib/modules";
import type { Mode } from "@/lib/whatsapp/inbox";
import { rpc, useAction, useModuleQuery, type ActionSpec, type FieldDef } from "./kit";

export interface Task { id: string; title: string; details: string | null; area: string; status: string; assignee: string | null; due_at: string | null; next_action: string | null; origin_type: string | null; origin_id: string | null; suggested_by: string | null; created_at: string }
export const AREAS = { operation: "Operação", sales: "Vendas", maintenance: "Oficina", finance: "Financeiro", legal: "Jurídico" } as Record<string, string>;

export function useTeam() {
  const q = useModuleQuery<{ user_id: string; email: string; role: string }[]>(() => rpc("team_members"), [{ user_id: "t1", email: "atendimento@exemplo.com", role: "operator" }, { user_id: "t2", email: "financeiro@exemplo.com", role: "finance" }]);
  const list = q.data ?? [];
  return { options: list.map((m) => ({ value: m.user_id, label: m.email })), name: (id: string | null) => (id ? (list.find((m) => m.user_id === id)?.email ?? "Pessoa fora da equipe") : "Sem responsável") };
}

export function taskSpec(team: { value: string; label: string }[], preset: Partial<Task> & { dedupe?: string } = {}): ActionSpec {
  const fields: FieldDef[] = [{ name: "title", label: "O que precisa ser feito", required: true, wide: true, maxLength: 160 }, { name: "assignee", label: "Responsável", type: "select", options: team, placeholder: "Definir depois" }, { name: "due", label: "Prazo", type: "datetime-local" }, { name: "area", label: "Área", type: "select", required: true, options: Object.entries(AREAS).map(([value, label]) => ({ value, label })), hint: "Jurídico e Financeiro só aparecem para quem tem o perfil" }, { name: "next", label: "Próxima ação" }, { name: "details", label: "Contexto", type: "textarea" }];
  const local = preset.due_at ? new Date(preset.due_at).toLocaleString("sv-SE", { timeZone: "America/Sao_Paulo" }).slice(0, 16).replace(" ", "T") : "";
  return {
    title: preset.id ? "Editar tarefa" : "Nova tarefa", fields, initial: { title: preset.title ?? "", assignee: preset.assignee ?? "", due: local, area: preset.area ?? "operation", next: preset.next_action ?? "", details: preset.details ?? "" },
    run: (v) => rpc("save_task", { p_id: preset.id ?? null, p: { title: v.title, assignee: v.assignee, dueAt: v.due ? new Date(`${v.due}:00-03:00`).toISOString() : "", area: v.area, nextAction: v.next, details: v.details, originType: preset.origin_type ?? "", originId: preset.origin_id ?? "", dedupeKey: preset.dedupe ?? "" } }),
  };
}

/** Na conversa: assumir cala o robô na hora; devolver volta ao modo que estava antes. */
export function ConversationDuty({ jid, name, mode, onMode }: { jid: string; name: string; mode: Mode; onMode: (m: Mode) => void }) {
  const { modules } = useOrganization();
  if (!moduleOn(modules, "team_inbox")) return null;
  return <Duty jid={jid} name={name} mode={mode} onMode={onMode} />;
}
function Duty({ jid, name, mode, onMode }: { jid: string; name: string; mode: Mode; onMode: (m: Mode) => void }) {
  const team = useTeam();
  const action = useAction();
  const [busy, setBusy] = useState(false);
  const act = async (a: "take" | "release") => {
    setBusy(true);
    try {
      onMode(await rpc<Mode>("take_conversation", { p_provider: "evolution", p_jid: jid, p_action: a }));
      toast.success(a === "take" ? "Conversa com você. O robô parou de responder." : "Atendimento automático retomado.");
    } catch (e) { toast.error((e as Error).message); }
    setBusy(false);
  };
  return (
    <div className="flex flex-wrap gap-2 border-b border-line px-3 py-2">
      {mode !== "human" ? <Button size="sm" disabled={busy} onClick={() => act("take")}><Hand /> Assumir conversa</Button> : <Button size="sm" variant="outline" disabled={busy} onClick={() => act("release")}><Undo2 /> Devolver ao robô</Button>}
      <Button size="sm" variant="ghost" onClick={() => action.open(taskSpec(team.options, { title: `Responder ${name}`, origin_type: "conversation", origin_id: jid }))}><ListTodo /> Criar tarefa</Button>
      {action.dialog}
    </div>
  );
}

"use client";

import { Check, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { ItemList, ModulePage, Section, State, hoursFromNow, rows, rpc, useAction, useModule, useModuleQuery, when } from "@/components/modules/kit";
import { AREAS, taskSpec, useTeam, type Task } from "@/components/modules/tasks";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/form";
import { ROUTES, type Tone } from "@/lib/constants";

const STATUS: Record<string, [string, Tone]> = { open: ["A fazer", "warning"], doing: ["Em andamento", "info"], waiting: ["Aguardando", "neutral"], done: ["Feita", "success"], cancelled: ["Cancelada", "neutral"] };
const sample = (id: string, o: Partial<Task>): Task => ({ id, title: "", details: null, area: "operation", status: "open", assignee: "t1", due_at: null, next_action: null, origin_type: null, origin_id: null, suggested_by: null, created_at: hoursFromNow(-5), ...o });

export default function TasksPage() {
  const { allowed } = useModule("team_inbox");
  const team = useTeam();
  const [area, setArea] = useState(""), [who, setWho] = useState("");
  const query = useModuleQuery(async (db) => ({ list: await rows<Task>(db.from("team_tasks").select("*").neq("status", "cancelled").order("due_at", { nullsFirst: false }).limit(500)), now: new Date().toISOString() }), { list: [sample("1", { title: "Confirmar devolução do Onix", due_at: hoursFromNow(-2), next_action: "Ligar para o cliente" }), sample("2", { title: "Responder proposta da frota", area: "sales", due_at: hoursFromNow(20), assignee: null }), sample("3", { title: "Conferir Pix sem identificação", area: "finance", assignee: "t2", status: "doing" })], now: hoursFromNow(0) });
  const action = useAction(query.reload);
  const { list, now } = query.data ?? { list: [], now: "" }, canEdit = allowed("operate") || allowed("finance");
  const shown = list.filter((t) => (!area || t.area === area) && (!who || t.assignee === who)), open = shown.filter((t) => t.status !== "done"), late = open.filter((t) => t.due_at && t.due_at < now), rest = open.filter((t) => !late.includes(t)), done = shown.filter((t) => t.status === "done").slice(0, 20);
  const move = (t: Task, status: string) => rpc("save_task", { p_id: t.id, p: { status } }).then(() => { toast.success(STATUS[status][0]); query.reload(); }, (e: Error) => toast.error(e.message));
  const item = (t: Task) => ({
    id: t.id, title: t.title, detail: <>{AREAS[t.area]} · {team.name(t.assignee)} · {t.due_at ? `prazo ${when(t.due_at)}` : "sem prazo"}{t.next_action && <span className="block">Próxima ação: {t.next_action}</span>}{t.details && <span className="block whitespace-pre-line">{t.details}</span>}{t.suggested_by === "ai" && <span className="block">Sugerida pela IA: confira antes de agir.</span>}</>, state: <State map={STATUS} value={t.status} />,
    actions: canEdit && <>{t.origin_type === "conversation" && <Button asChild size="sm" variant="ghost"><Link href={ROUTES.conversations}>Abrir conversas</Link></Button>}{t.status === "open" && <Button size="sm" variant="outline" onClick={() => move(t, "doing")}>Começar</Button>}{t.status !== "done" ? <Button size="sm" onClick={() => move(t, "done")}><Check /> Concluir</Button> : <Button size="sm" variant="ghost" onClick={() => move(t, "open")}>Reabrir</Button>}<Button size="sm" variant="ghost" onClick={() => action.open(taskSpec(team.options, t))}>Editar</Button></>,
  });
  return (
    <ModulePage module="team_inbox" tour="tasks" query={query} actions={canEdit && <Button data-tour="tasks-new" onClick={() => action.open(taskSpec(team.options))}><Plus /> Nova tarefa</Button>}>
      <div className="mb-4 flex flex-wrap gap-2" data-tour="tasks-filters"><Select aria-label="Área" value={area} onChange={(e) => setArea(e.target.value)} options={Object.entries(AREAS).map(([value, label]) => ({ value, label }))} placeholder="Todas as áreas" className="w-44" /><Select aria-label="Responsável" value={who} onChange={(e) => setWho(e.target.value)} options={team.options} placeholder="Todos" className="w-60" /></div>
      {late.length > 0 && <Section title={`Fora do prazo (${late.length})`}><ItemList empty={{ title: "" }} items={late.map(item)} /></Section>}
      <Section title="A fazer" tour="tasks-list"><ItemList empty={{ title: "Nenhuma tarefa aberta", description: "Crie aqui ou a partir de uma conversa." }} items={rest.map(item)} /></Section>
      {done.length > 0 && <Section title="Concluídas"><ItemList empty={{ title: "" }} items={done.map(item)} /></Section>}
      {action.dialog}
    </ModulePage>
  );
}

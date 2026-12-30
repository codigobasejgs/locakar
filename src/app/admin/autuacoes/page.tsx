"use client";

import { FileScan, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ItemList, ModulePage, Section, State, brl, parseCents, rows, rpc, useAction, useModule, useModuleQuery, when } from "@/components/modules/kit";
import { Button } from "@/components/ui/button";
import { useAdminData, useLookups } from "@/hooks/use-admin-data";
import type { Tone } from "@/lib/constants";
import { readFineText } from "@/lib/contract-review";
import { cents } from "@/lib/finance";
import { formatDate, todaySP } from "@/lib/utils";

interface Step { id: string; fine_id: string; kind: string; status: string; due_on: string | null; due_checked_at: string | null; protocol: string | null; sent_at: string | null; note: string | null; draft: string | null }
interface Candidates { at: string | null; certain: boolean; reason: string | null; candidates: { rentalId: string | null; driverId: string | null; payerId: string | null; from: string; to: string | null; exact: boolean; source: string }[] }
const KIND: Record<string, string> = { confirm_driver: "Confirmar condutor", indicate_driver: "Indicar condutor", defense: "Defesa prévia", appeal: "Recurso", payment: "Pagamento", proof: "Comprovante" };
const STATUS: Record<string, [string, Tone]> = { open: ["A fazer", "warning"], ready: ["Pronta", "info"], sent: ["Enviada", "success"], accepted: ["Aceita pelo órgão", "success"], refused: ["Recusada pelo órgão", "danger"], dismissed: ["Não se aplica", "neutral"] };
const SOURCE: Record<string, string> = { rental: "contrato de locação", swap: "troca de veículo", driver_change: "troca de condutor", manual: "registro da equipe" };

export default function FinesProtocolPage() {
  const { data, reload } = useAdminData();
  const { clientName, clientOptions, vehicleById } = useLookups();
  const { allowed } = useModule("fine_protocol");
  const today = todaySP(), f0 = data!.fines[0];
  const [found, setFound] = useState<Record<string, Candidates>>({});
  const query = useModuleQuery<Step[]>((db) => rows(db.from("fine_steps").select("*").order("created_at")), f0 ? [{ id: "1", fine_id: f0.id, kind: "indicate_driver", status: "open", due_on: today, due_checked_at: null, protocol: null, sent_at: null, note: null, draft: null }] : []);
  const action = useAction(query.reload);
  const steps = query.data ?? [], fines = [...data!.fines].sort((a, b) => b.infractionDate.localeCompare(a.infractionDate));
  const look = async (id: string) => { try { setFound({ ...found, [id]: await rpc<Candidates>("fine_candidates", { p_fine: id }) }); } catch (e) { toast.error((e as Error).message); } };
  const register = (v: Record<string, string> = {}, scanned = false) => action.open({
    title: "Registrar multa", submit: "Registrar", size: "lg", initial: v, success: "Multa registrada. Se o auto já existia, nada foi duplicado.", description: scanned ? "Lemos estes campos no próprio aparelho. Confira um a um na notificação: leitura automática pode errar." : "O número do auto evita cadastro repetido.",
    fields: [{ name: "noticeNumber", label: "Número do auto", required: true }, { name: "plate", label: "Placa", required: true }, { name: "date", label: "Data da infração", type: "date", required: true }, { name: "time", label: "Hora da infração", type: "time", hint: "Sem hora não há indicação automática" }, { name: "agency", label: "Órgão autuador" }, { name: "place", label: "Local" }, { name: "amount", label: "Valor (R$)", type: "money", required: true }, { name: "dueDate", label: "Vencimento", type: "date" }, { name: "indicateUntil", label: "Prazo para indicar condutor", type: "date", hint: "Copie da notificação" }, { name: "description", label: "Descrição", wide: true }],
    run: async (x) => { const id = await rpc<string>("register_fine", { p: { ...x, amount: parseCents(x.amount) / 100 } }); await reload("fines", id); },
  });
  const scan = async (file?: File) => {
    if (!file) return;
    try {
      const { documentText } = await import("@/lib/crlv"), found = (t: string) => { const x = readFineText(t); return Boolean(x.plate || x.noticeNumber); }, note = toast.loading("Lendo o PDF neste aparelho…");
      const r = readFineText(await documentText(file, found).finally(() => toast.dismiss(note)));
      if (!r.plate && !r.noticeNumber) throw new Error("Não reconheci os dados. Digite manualmente.");
      register(Object.fromEntries(Object.entries({ ...r, amount: r.amount?.replace(".", ",") }).map(([k, x]) => [k, x ?? ""])), true);
    } catch (e) { toast.error((e as Error).message || "Não foi possível ler o arquivo. Digite manualmente."); register(); }
  };
  const step = (fine: string, kind: string, s?: Step) => action.open({
    title: KIND[kind], submit: "Salvar", initial: { status: s?.status ?? "open", due: s?.due_on ?? "", checked: s?.due_checked_at ? "1" : "", protocol: s?.protocol ?? "", sent: s?.sent_at?.slice(0, 10) ?? "", draft: s?.draft ?? "", note: s?.note ?? "" }, description: "O sistema não envia nada ao órgão. “Enviada” exige protocolo ou recibo real.",
    fields: [{ name: "status", label: "Situação", type: "select", required: true, options: Object.entries(STATUS).map(([value, [label]]) => ({ value, label })) }, { name: "due", label: "Prazo", type: "date" }, { name: "checked", label: "Conferi o prazo na notificação e no órgão", type: "checkbox" }, { name: "protocol", label: "Protocolo ou recibo", required: true, show: (v) => ["sent", "accepted", "refused"].includes(v.status) }, { name: "sent", label: "Enviada em", type: "date", required: true, show: (v) => ["sent", "accepted", "refused"].includes(v.status) }, ...(["defense", "appeal"].includes(kind) ? [{ name: "draft", label: "Minuta", type: "textarea" as const, hint: "Revise com o jurídico" }] : []), { name: "note", label: "Observação", type: "textarea" }],
    run: (v) => rpc("save_fine_step", { p_fine: fine, p_kind: kind, p: { status: v.status, dueOn: v.due, dueChecked: v.checked === "1" && !s?.due_checked_at, protocol: v.protocol, sentAt: v.sent ? `${v.sent}T12:00:00-03:00` : "", draft: v.draft || null, note: v.note || null } }),
  });
  const confirm = (fine: string, c?: Candidates["candidates"][number]) => action.open({ title: "Confirmar condutor", submit: "Confirmar", initial: { driver: c?.driverId ?? "", evidence: c ? `${SOURCE[c.source] ?? c.source} de ${when(c.from)} a ${c.to ? when(c.to) : "em aberto"}` : "" }, fields: [{ name: "driver", label: "Condutor", type: "select", required: true, options: clientOptions }, { name: "evidence", label: "Evidência", type: "textarea", required: true, hint: "Contrato, vistoria, troca ou declaração usada" }], run: async (v) => { await rpc("assign_fine_driver", { p_fine: fine, p_driver: v.driver, p_rental: c?.rentalId ?? null, p_evidence: v.evidence }); await reload("fines", fine); } });
  const urgent = steps.filter((s) => ["open", "ready"].includes(s.status) && s.due_on).sort((a, b) => a.due_on!.localeCompare(b.due_on!)).slice(0, 8);

  return (
    <ModulePage module="fine_protocol" tour="fineprotocol" query={query} actions={allowed("operate") && <><Button asChild variant="outline"><label className="cursor-pointer"><FileScan /> Ler PDF da notificação<input type="file" accept="application/pdf" className="sr-only" onChange={(e) => { void scan(e.target.files?.[0]); e.target.value = ""; }} /></label></Button><Button data-tour="fineprotocol-new" onClick={() => register()}><Plus /> Registrar multa</Button></>}>
      {urgent.length > 0 && <Section title="Prazos mais próximos" tour="fineprotocol-due"><ItemList empty={{ title: "" }} items={urgent.map((s) => { const f = data!.fines.find((x) => x.id === s.fine_id); return { id: s.id, title: `${KIND[s.kind]} · auto ${f?.noticeNumber ?? "—"}`, detail: `${s.due_on! < today ? "Venceu" : "Vence"} em ${formatDate(s.due_on!)} · ${s.due_checked_at ? "prazo conferido" : "prazo ainda não conferido na notificação"}`, state: <State map={STATUS} value={s.status} />, actions: <Button size="sm" onClick={() => step(s.fine_id, s.kind, s)}>Atualizar</Button> }; })} /></Section>}
      <Section title="Multas" tour="fineprotocol-list"><ItemList empty={{ title: "Nenhuma multa" }} items={fines.slice(0, 100).map((f) => {
        const mine = steps.filter((s) => s.fine_id === f.id), c = found[f.id];
        return {
          id: f.id, title: `${f.noticeNumber} · ${vehicleById.get(f.vehicleId)?.plate ?? "—"}`, detail: <>{formatDate(f.infractionDate)}{f.infractionTime ? ` às ${f.infractionTime}` : " · sem hora"}{f.agency && ` · ${f.agency}`}{f.place && ` · ${f.place}`}<span className="block">Condutor: {f.clientId ? clientName(f.clientId) : "a confirmar"}</span></>, value: brl(cents(f.amount)),
          actions: <><Button size="sm" variant="outline" onClick={() => look(f.id)}>Quem estava com o carro</Button>{["indicate_driver", "defense", "appeal", "payment"].map((k) => { const s = mine.find((x) => x.kind === k); return <Button key={k} size="sm" variant="ghost" onClick={() => step(f.id, k, s)}>{KIND[k]}{s ? `: ${STATUS[s.status][0].toLowerCase()}` : ""}</Button>; })}</>,
          extra: c && <div className="mt-3 rounded-xl border border-line p-3 text-sm" aria-live="polite">
            <p className={c.certain ? "font-semibold text-emerald-300" : "font-semibold text-amber-300"}>{c.certain ? "Um único condutor com horário conhecido. Confirme com a evidência." : c.reason}</p>
            <ul className="mt-2 space-y-2">{c.candidates.map((x, i) => <li key={i} className="flex flex-wrap items-center justify-between gap-2"><span>{x.driverId ? clientName(x.driverId) : `${clientName(x.payerId ?? undefined)} (empresa: condutor não informado)`} · {when(x.from)} a {x.to ? when(x.to) : "em aberto"}<span className="block text-muted">Origem: {SOURCE[x.source] ?? x.source}{x.exact ? "" : " · horário não registrado, período estimado pela data"}</span></span>{allowed("operate") && x.driverId && <Button size="sm" variant="outline" onClick={() => confirm(f.id, x)}>É este</Button>}</li>)}</ul>
            {allowed("operate") && <Button size="sm" variant="ghost" className="mt-2" onClick={() => confirm(f.id)}>Informar outra pessoa</Button>}
          </div>,
        };
      })} /></Section>
      {action.dialog}
    </ModulePage>
  );
}

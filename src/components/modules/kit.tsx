"use client";

import { AlertTriangle, LoaderCircle, Lock, RefreshCw, WifiOff } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PageHeader } from "@/components/admin/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, EmptyState } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { Checkbox, Field, Input, Select, Textarea } from "@/components/ui/form";
import { useOrganization } from "@/hooks/use-organization";
import type { Tone } from "@/lib/constants";
import { moduleOf, moduleOn, type ModuleKey } from "@/lib/modules";
import { allRows } from "@/lib/all-rows";
import { can, type Permission } from "@/lib/permissions";
import { getSupabase } from "@/lib/supabase/client";
import { isSupabaseEnabled } from "@/lib/supabase/env";
import { assertSameOrg } from "@/lib/org-path";
import { cn, formatCurrency } from "@/lib/utils";
import { dbErrorMessage } from "@/repositories/mapping";

/* ---------- Dados ---------- */

export const brl = (cents: number | null | undefined) => (cents == null ? "—" : formatCurrency(cents / 100));
/** "1.234,56" ou "1234.56" → centavos. NaN quando não é número. */
export function parseCents(v: string) {
  const t = v.trim().replace(/[R$\s]/g, "");
  if (!/^-?[\d.,]+$/.test(t)) return NaN;
  const n = t.includes(",") ? Number(t.replace(/\./g, "").replace(",", ".")) : Number(t);
  return Math.round(n * 100);
}

export class DemoError extends Error {}

/** Ação de módulo: função no banco com papel, locadora e módulo conferidos lá. Lança mensagem pronta para a tela. */
export async function rpc<T = unknown>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!isSupabaseEnabled) throw new DemoError("Demonstração: esta ação não grava nada. No sistema real ela é confirmada aqui.");
  await assertSameOrg();
  return ownRpc<T>(name, args);
}

/** Função que depende só de quem está logado (parceiro externo não pertence a nenhuma locadora). */
export async function ownRpc<T = unknown>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await getSupabase().rpc(name, args);
  if (error) throw new Error(dbErrorMessage(error));
  return data as T;
}

/** Função que devolve linhas: busca de 1.000 em 1.000 (limite da API) até o fim. */
export async function rpcRows<T>(name: string, args: Record<string, unknown> = {}): Promise<T[]> {
  return rows<T>(allRows(getSupabase().rpc(name, args)));
}

/** Consulta com carregamento, erro e nova tentativa. Na demonstração devolve `sample`. `stale`: os dados ainda são da seleção anterior (`key` mudou). */
export function useModuleQuery<T>(load: (db: SupabaseClient) => Promise<T>, sample: T, key = "") {
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean; key: string }>({ data: isSupabaseEnabled ? null : sample, error: null, loading: isSupabaseEnabled, key });
  const fn = useRef(load);
  useEffect(() => { fn.current = load; });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!isSupabaseEnabled) return;
    let alive = true;
    fn.current(getSupabase()).then(
      (data) => alive && setState({ data, error: null, loading: false, key }),
      (e: Error) => alive && setState((s) => ({ data: s.data, error: e.message, loading: false, key })),
    );
    return () => { alive = false; };
  }, [tick, key]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, reload, stale: isSupabaseEnabled && state.key !== key };
}

/** Linhas de uma consulta PostgREST, com erro legível. */
export async function rows<T>(q: PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>): Promise<T[]> {
  const { data, error } = await q;
  if (error) throw new Error(dbErrorMessage(error));
  return (data as T[] | null) ?? [];
}

const subscribeOnline = (f: () => void) => {
  window.addEventListener("online", f);
  window.addEventListener("offline", f);
  return () => { window.removeEventListener("online", f); window.removeEventListener("offline", f); };
};
export const useOnline = () => useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);

/* ---------- Página ---------- */

export function useModule(key: ModuleKey) {
  const { modules, role, loading } = useOrganization();
  return { on: moduleOn(modules, key), loading, allowed: (p: Permission) => can(role ?? undefined, p) };
}

/** Moldura das telas de módulo: desligado, sem permissão, carregando, erro e sem conexão têm cada um a sua mensagem. */
export function ModulePage({ module, title, description, tour, actions, query, children }: {
  module: ModuleKey;
  title?: string;
  description?: string;
  tour: string;
  actions?: React.ReactNode;
  query?: { loading: boolean; error: string | null; reload: () => void };
  children: React.ReactNode;
}) {
  const def = moduleOf(module);
  const { on, loading, allowed } = useModule(module);
  const online = useOnline();
  const ready = on && allowed(def.view);
  return (
    <>
      <PageHeader tour={tour} title={title ?? def.label} description={description ?? def.description} actions={ready ? actions : undefined} />
      {!online && (
        <p role="status" className="mb-4 flex items-center gap-2 rounded-xl border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-sm text-amber-100"><WifiOff className="size-4 shrink-0" /> Sem conexão. O que você digitou fica na tela; envie quando a internet voltar.</p>
      )}
      {ready && def.external && <p className="mb-4 rounded-xl border border-line bg-surface px-4 py-3 text-sm text-muted">{def.external}</p>}
      {loading ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted"><LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" /> Carregando…</p>
      ) : !on ? (
        <Card className="p-8 text-center">
          <Lock className="mx-auto mb-3 size-6 text-muted" aria-hidden />
          <p className="font-semibold">Recurso desligado para a sua locadora</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted">{def.description} Peça a ativação à equipe da Frota Easy. Nada muda na sua operação enquanto ele estiver desligado.</p>
        </Card>
      ) : !allowed(def.view) ? (
        <Card><EmptyState title="Seu perfil não tem acesso a esta tela" description="Fale com o proprietário ou administrador da locadora." /></Card>
      ) : query?.error ? (
        <div role="alert" className="rounded-2xl border border-red-400/30 bg-red-400/[0.06] p-6 text-center">
          <p className="font-semibold">Não foi possível carregar</p>
          <p className="mt-1 text-sm text-muted">{query.error}</p>
          <Button className="mt-4" variant="outline" onClick={query.reload}><RefreshCw /> Tentar de novo</Button>
        </div>
      ) : query?.loading ? (
        <p role="status" className="flex items-center gap-2 text-sm text-muted"><LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" /> Carregando…</p>
      ) : children}
    </>
  );
}

export function Section({ title, description, action, children, className, tour }: { title: string; description?: string; action?: React.ReactNode; children: React.ReactNode; className?: string; tour?: string }) {
  return (
    <section data-tour={tour} className={cn("mt-6 first:mt-0", className)}>
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="font-display text-base font-semibold">{title}</h2>
          {description && <p className="text-sm text-muted">{description}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

export const State = ({ map, value }: { map: Record<string, [string, Tone]>; value: string }) => <Badge tone={map[value]?.[1] ?? "neutral"}>{map[value]?.[0] ?? value}</Badge>;

/** Lista de linhas: título, detalhe, valor, situação e ações. Vira cartões no celular sem rolagem lateral. */
export function ItemList({ items, empty }: { items: { id: string; title: React.ReactNode; detail?: React.ReactNode; value?: React.ReactNode; state?: React.ReactNode; actions?: React.ReactNode; extra?: React.ReactNode }[]; empty: { title: string; description?: string } }) {
  if (!items.length) return <Card><EmptyState {...empty} /></Card>;
  return (
    <Card>
      <ul className="divide-y divide-line">
        {items.map((i) => (
          <li key={i.id} className="p-4">
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
              <div className="min-w-0 flex-1 basis-56">
                <div className="break-words font-medium">{i.title}</div>
                {i.detail && <div className="mt-0.5 break-words text-sm text-muted">{i.detail}</div>}
              </div>
              {(i.value != null || i.state) && (
                <div className="flex flex-wrap items-center gap-3">
                  {i.value != null && <span className="font-semibold tabular-nums">{i.value}</span>}
                  {i.state}
                </div>
              )}
              {i.actions && <div className="flex w-full flex-wrap gap-2 sm:w-auto">{i.actions}</div>}
            </div>
            {i.extra}
          </li>
        ))}
      </ul>
    </Card>
  );
}

/* ---------- Formulário de ação ---------- */

export interface FieldDef {
  name: string;
  label: string;
  type?: "text" | "textarea" | "money" | "number" | "date" | "datetime-local" | "time" | "email" | "tel" | "select" | "checkbox" | "checks" | "file";
  options?: { value: string; label: string }[];
  required?: boolean;
  hint?: string;
  placeholder?: string;
  wide?: boolean;
  accept?: string;
  min?: number | string;
  max?: number | string;
  maxLength?: number;
  show?: (v: Values) => boolean;
}
export type Values = Record<string, string> & { __files?: never };
export interface ActionSpec {
  title: string;
  description?: React.ReactNode;
  fields?: FieldDef[];
  initial?: Record<string, string>;
  submit?: string;
  danger?: boolean;
  success?: string;
  size?: "sm" | "md" | "lg";
  /** Lança para manter o formulário aberto com a mensagem (o que foi digitado não se perde). */
  run: (v: Values, files: Record<string, File | undefined>) => Promise<unknown>;
}

/** Um diálogo para todas as ações de módulo: valida, mostra o erro no lugar, não fecha se falhar e não envia duas vezes. */
export function useAction(after?: () => void) {
  const [spec, setSpec] = useState<ActionSpec | null>(null);
  return { open: (s: ActionSpec) => setSpec(s), dialog: spec ? <ActionDialog key={spec.title} spec={spec} onClose={() => setSpec(null)} onDone={after} /> : null };
}

function ActionDialog({ spec, onClose, onDone }: { spec: ActionSpec; onClose: () => void; onDone?: () => void }) {
  const [v, setV] = useState<Values>(() => ({ ...Object.fromEntries((spec.fields ?? []).map((f) => [f.name, ""])), ...spec.initial }) as Values);
  const files = useRef<Record<string, File | undefined>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: string, value: string) => setV((s) => ({ ...s, [k]: value }) as Values);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    for (const f of spec.fields ?? []) if (f.type === "money" && v[f.name] && Number.isNaN(parseCents(v[f.name]))) return setError(`${f.label}: digite um valor como 1.250,00.`);
    setBusy(true);
    setError(null);
    try {
      await spec.run(v, files.current);
      toast.success(spec.success ?? "Pronto.");
      onDone?.();
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()} title={spec.title} size={spec.size ?? "md"}
      footer={<>
        <Button variant="outline" type="button" disabled={busy} onClick={onClose}>Voltar</Button>
        <Button type="submit" form="module-action" disabled={busy} variant={spec.danger ? "danger" : undefined}>{busy ? "Enviando…" : (spec.submit ?? "Salvar")}</Button>
      </>}>
      <form id="module-action" onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        {spec.description && <div className="text-sm text-muted sm:col-span-2">{spec.description}</div>}
        {(spec.fields ?? []).filter((f) => !f.show || f.show(v)).map((f) => {
          const id = `ma-${f.name}`;
          const common = { id, name: f.name, required: f.required, value: v[f.name] ?? "", onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => set(f.name, e.target.value) };
          if (f.type === "checkbox") return <div key={f.name} className="sm:col-span-2"><Checkbox label={f.label} checked={v[f.name] === "1"} onChange={(e) => set(f.name, e.target.checked ? "1" : "")} required={f.required} />{f.hint && <p className="mt-1 text-xs text-muted">{f.hint}</p>}</div>;
          if (f.type === "checks") {
            const on = new Set((v[f.name] ?? "").split("|").filter(Boolean));
            return (
              <fieldset key={f.name} className="sm:col-span-2">
                <legend className="mb-2 text-sm font-medium">{f.label}</legend>
                <div className="grid max-h-56 gap-2 overflow-y-auto rounded-xl border border-line p-3 sm:grid-cols-2">
                  {(f.options ?? []).map((o) => <Checkbox key={o.value} label={o.label} checked={on.has(o.value)} onChange={(e) => { const n = new Set(on); if (e.target.checked) n.add(o.value); else n.delete(o.value); set(f.name, [...n].join("|")); }} />)}
                  {!f.options?.length && <p className="text-sm text-muted">Nada para escolher.</p>}
                </div>
                {f.hint && <p className="mt-1 text-xs text-muted">{f.hint}</p>}
              </fieldset>
            );
          }
          return (
            <Field key={f.name} label={f.label} htmlFor={id} required={f.required} hint={f.hint} className={f.wide || f.type === "textarea" ? "sm:col-span-2" : undefined}>
              {f.type === "textarea" ? <Textarea {...common} rows={4} maxLength={f.maxLength ?? 4000} placeholder={f.placeholder} />
                : f.type === "select" ? <Select {...common} options={f.options ?? []} placeholder={f.placeholder ?? "Selecione"} />
                : f.type === "file" ? <Input id={id} type="file" accept={f.accept} required={f.required} onChange={(e) => { files.current[f.name] = e.target.files?.[0]; }} />
                : <Input {...common} type={f.type === "money" ? "text" : (f.type ?? "text")} inputMode={f.type === "money" ? "decimal" : undefined} step={f.type === "number" ? "any" : undefined} min={f.min} max={f.max} maxLength={f.maxLength} placeholder={f.placeholder ?? (f.type === "money" ? "0,00" : undefined)} />}
            </Field>
          );
        })}
        {error && <p role="alert" className="flex items-start gap-2 rounded-xl border border-red-400/30 bg-red-400/10 px-3 py-2 text-sm text-red-200 sm:col-span-2"><AlertTriangle className="mt-0.5 size-4 shrink-0" /> {error}</p>}
      </form>
    </Dialog>
  );
}

/** Data e hora no fuso informado (padrão: Brasília). */
export const when = (iso: string | null | undefined, tz = "America/Sao_Paulo", withTime = true) => (iso ? new Date(iso).toLocaleString("pt-BR", { timeZone: tz, day: "2-digit", month: "2-digit", year: "2-digit", ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}) }) : "—");

/** SHA-256 de um arquivo, calculado no aparelho. */
export async function fileSha256(file: Blob) {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Instante relativo a agora, para exemplos da demonstração. */
export const hoursFromNow = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

/** Convite de uso único do parceiro externo (item 19 e 27). Gerar outro invalida o anterior. */
export async function copyInvite(kind: "case" | "owner", id: string) {
  try {
    const token = await rpc<string>("partner_invite", { p_kind: kind, p_id: id });
    await navigator.clipboard.writeText(`${window.location.origin}/parceiro?convite=${token}`);
    toast.success("Convite copiado. Envie só para esta pessoa: vale uma vez.");
  } catch (e) { toast.error((e as Error).message); }
}

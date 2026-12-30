"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { isSupabaseEnabled } from "@/lib/supabase/env";

/** Chamadas do painel à rota /api/tenant-admin (somente equipe). */
export async function tenantAdminGet<T>(query: string): Promise<T | null> {
  const res = await fetch(`/api/tenant-admin?${query}`, { cache: "no-store" }).catch(() => null);
  if (!res?.ok) return null;
  return (await res.json().catch(() => null)) as T | null;
}

/**
 * Leitura com estado: `failed` separa "não carregou" de "está vazio" (ocorrência escondida é pior que erro na tela).
 * Na demonstração não há servidor: vale `empty`, que precisa ser uma constante fora do componente.
 */
export function useTenantAdmin<T>(query: string, empty: T) {
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  const get = useCallback(async () => (isSupabaseEnabled ? tenantAdminGet<T>(query) : empty), [query, empty]);
  useEffect(() => {
    let alive = true;
    get().then((r) => {
      if (!alive) return;
      if (r) setData(r);
      setFailed(!r);
    });
    return () => {
      alive = false;
    };
  }, [get]);
  const reload = async () => {
    const r = await get();
    if (r) setData(r);
    else if (data) toast.error("Não foi possível atualizar a lista. Recarregue a página.");
    setFailed(!r);
  };
  return { data, setData, failed, reload };
}

export function LoadFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-3 px-6 py-10 text-center">
      <p className="font-medium text-zinc-200">Não foi possível carregar</p>
      <p className="text-sm text-muted">Confira a internet e tente de novo.</p>
      <Button size="sm" variant="outline" onClick={onRetry}>
        Tentar de novo
      </Button>
    </div>
  );
}

export async function tenantAdminPost(body: Record<string, unknown>) {
  const res = await fetch("/api/tenant-admin", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? "Não foi possível concluir.");
}

export const when = (iso: string) => new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });

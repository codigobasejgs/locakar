"use client";

import { Download, FileArchive } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, EmptyState } from "@/components/ui/card";
import { isSupabaseEnabled } from "@/lib/supabase/env";
import { brl, when } from "./kit";

export interface Timeline { events: { at: string | null; type: string; id: string; title: string; detail?: string | null; cents?: number | null; hash?: string | null }[]; gaps: { type: string; id: string; message: string }[] }
const day = (iso: string | null) => (!iso ? "Sem data" : /T/.test(iso) ? when(iso) : iso.split("-").reverse().join("/"));

/** Fatos em ordem, com a origem de cada um, e o que está faltando. Usada pela equipe e pelo advogado convidado. */
export function CaseTimeline({ data }: { data: Timeline }) {
  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_18rem]">
      <Card className="p-4">
        {data.events.length === 0 ? <EmptyState title="Nenhum fato ainda" description="Vincule a locação, o contrato ou a multa para montar a linha do tempo." /> : (
          <ol className="relative space-y-4 border-l border-line pl-5">
            {data.events.map((e, i) => (
              <li key={`${e.type}${e.id}${i}`} className="relative">
                <span aria-hidden className="absolute -left-[1.6rem] top-1.5 size-2.5 rounded-full bg-brand-soft" />
                <p className="text-xs tabular-nums text-muted">{day(e.at)}</p>
                <p className="font-medium">{e.title}{e.cents ? <span className="ml-2 tabular-nums">{brl(e.cents)}</span> : null}</p>
                {e.detail && <p className="whitespace-pre-line break-words text-sm text-muted">{e.detail}</p>}
                {e.hash && <p className="break-all text-xs text-muted">Resumo digital {e.hash.slice(0, 24)}…</p>}
              </li>
            ))}
          </ol>
        )}
      </Card>
      <aside>
        <h3 className="mb-2 text-sm font-semibold">O que está faltando</h3>
        {data.gaps.length === 0 ? <p className="text-sm text-muted">Nenhuma lacuna nos registros vinculados.</p> : <ul className="space-y-2 text-sm">{data.gaps.map((g) => <li key={`${g.type}${g.id}${g.message}`} className="rounded-xl border border-amber-400/25 bg-amber-400/[0.06] px-3 py-2">{g.message}</li>)}</ul>}
      </aside>
    </div>
  );
}

export function CaseDownloads({ id }: { id: string }) {
  const [busy, setBusy] = useState("");
  const get = async (kind: "leitura" | "originais") => {
    if (!isSupabaseEnabled) return void toast.info("Demonstração: o pacote é gerado no sistema real.");
    setBusy(kind);
    try {
      const res = await fetch(`/api/casos/${id}/${kind}`);
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "Não foi possível gerar o arquivo.");
      const url = URL.createObjectURL(await res.blob());
      Object.assign(document.createElement("a"), { href: url, download: res.headers.get("content-disposition")?.match(/filename="([^"]+)"/)?.[1] ?? `caso-${kind}` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { toast.error((e as Error).message); }
    setBusy("");
  };
  return <><Button variant="outline" disabled={Boolean(busy)} onClick={() => get("leitura")}><Download /> {busy === "leitura" ? "Gerando…" : "PDF de leitura"}</Button><Button variant="outline" disabled={Boolean(busy)} onClick={() => get("originais")}><FileArchive /> {busy === "originais" ? "Gerando…" : "Pacote de originais"}</Button></>;
}

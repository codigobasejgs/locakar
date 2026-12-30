import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { HttpError } from "@/lib/server/supabase";

/**
 * Item 30: consultas pontuais à BrasilAPI (README do projeto lido em 28/12/2026: sem varredura automática e com volume
 * de "uma pessoa real requisitando um determinado dado"). Por isso: só sob demanda, uma chamada por assunto, cache longo
 * no banco para todas as locadoras e pausa depois de falha. Uso comercial não é tratado no README: confirmar antes do piloto.
 */
export type SourceKey = "municipios" | "feriados";
export interface SourceResult { source: string; url: string; fetchedAt: string; stale: boolean; items: { name: string; code?: string; date?: string }[] }
const DAY = 86_400_000;
const UFS = "AC AL AM AP BA CE DF ES GO MA MG MS MT PA PB PE PI PR RJ RN RO RR RS SC SE SP TO".split(" ");

const SOURCES: Record<SourceKey, { ttl: number; url: (p: string) => string; valid: (p: string) => boolean; parse: (j: unknown) => SourceResult["items"] }> = {
  municipios: {
    ttl: 90 * DAY, valid: (p) => UFS.includes(p), url: (p) => `https://brasilapi.com.br/api/ibge/municipios/v1/${p}`,
    parse: (j) => (Array.isArray(j) ? j : []).flatMap((x) => (typeof x?.nome === "string" ? [{ name: x.nome, code: String(x.codigo_ibge ?? "") }] : [])),
  },
  feriados: {
    ttl: 30 * DAY, valid: (p) => /^20\d{2}$/.test(p), url: (p) => `https://brasilapi.com.br/api/feriados/v1/${p}`,
    parse: (j) => (Array.isArray(j) ? j : []).flatMap((x) => (typeof x?.name === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x?.date) ? [{ name: x.name, date: x.date }] : [])),
  },
};

export async function publicSource(db: SupabaseClient, source: SourceKey, param: string, opts: { fetch?: typeof fetch; now?: number } = {}): Promise<SourceResult> {
  const def = SOURCES[source], p = param.toUpperCase(), now = opts.now ?? Date.now();
  if (!def?.valid(p)) throw new HttpError(400, "Consulta inválida.");
  const key = `${source}:${p}`, url = def.url(p), iso = (t: number) => new Date(t).toISOString();
  const { data: row } = await db.from("public_source_cache").select("data,fetched_at,expires_at,cooldown_until").eq("key", key).maybeSingle();
  const cached = row?.data ? { source: "BrasilAPI", url, fetchedAt: row.fetched_at as string, items: row.data as SourceResult["items"] } : null;
  if (cached && Date.parse(row!.expires_at as string) > now) return { ...cached, stale: false };
  const offline = () => { if (cached) return { ...cached, stale: true }; throw new HttpError(503, "A fonte pública não respondeu agora. Preencha manualmente: nada depende desta consulta."); };
  if (row?.cooldown_until && Date.parse(row.cooldown_until as string) > now) return offline();
  try {
    const res = await (opts.fetch ?? fetch)(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(6000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const items = def.parse(await res.json());
    if (!items.length) throw new Error("resposta sem dados no formato esperado");
    await db.from("public_source_cache").upsert({ key, source: "BrasilAPI", data: items, fetched_at: iso(now), expires_at: iso(now + def.ttl), cooldown_until: null, last_error: null });
    return { source: "BrasilAPI", url, fetchedAt: iso(now), stale: false, items };
  } catch (e) {
    // Limite de consumo pede pausa maior.
    const wait = /HTTP 429/.test((e as Error).message) ? 6 * 3_600_000 : 10 * 60_000;
    await db.from("public_source_cache").upsert({ key, source: "BrasilAPI", ...(row ? { data: row.data, fetched_at: row.fetched_at, expires_at: row.expires_at } : {}), cooldown_until: iso(now + wait), last_error: (e as Error).message.slice(0, 200) });
    return offline();
  }
}

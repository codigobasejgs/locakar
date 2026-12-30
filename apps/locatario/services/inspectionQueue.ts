import AsyncStorage from "@react-native-async-storage/async-storage";
import { DAMAGE_SLOT, INSPECTION_ITEMS, PHOTO_SLOTS, type FuelLevel } from "../constants/tenant";
import { ApiError, api } from "./api";
import { readCache, removeCache, writeCache } from "./cache";
import { dropOwner, dropPhotos, photoUri } from "./photoStore";
import { supabase } from "./supabase";
import { uploadImage } from "./upload";

/** Rascunho salvo no aparelho a cada passo, preso à conta que começou: outra pessoa no mesmo aparelho não vê nem envia. */
export interface Draft {
  requestId: string;
  rentalId: string;
  kind: string;
  km: string;
  fuel: FuelLevel | null;
  items: Record<string, { ok: boolean | null; note: string }>;
  photos: Record<string, string>; // slot → referência local ou link temporário (WhatsApp)
  damagePhotos: string[];
  damages: string;
  notes: string;
  uploaded: Record<string, string>; // referência → caminho no Storage (reenvio não sobe de novo)
  /** Assinada e pronta: o app envia sozinho quando a internet voltar. */
  queued?: { at: string; signature: string };
  /** O servidor recusou: a pessoa precisa corrigir. */
  problem?: string;
}

const PREFIX = "locakar:";
export const draftKey = (owner: string, rentalId: string, kind: string) => `vistoria:${owner}:${rentalId}:${kind}`;
const keysOf = async (owner: string) => (await AsyncStorage.getAllKeys().catch(() => [] as readonly string[])).filter((k) => k.startsWith(`${PREFIX}vistoria:${owner}:`)).map((k) => k.slice(PREFIX.length));

export async function pendingInspections(owner: string) {
  const all = await Promise.all((await keysOf(owner)).map(async (key) => ({ key, draft: await readCache<Draft>(key) })));
  return all.filter((x): x is { key: string; draft: Draft } => Boolean(x.draft));
}

/** Envia fotos que faltam e registra. O servidor reconhece `requestId`: repetir não cria outra vistoria. */
/** Parte do nome que muda com a foto: trocar a foto de um ângulo gera outro arquivo. */
const photoTag = (ref: string) => ref.replace(/[^A-Za-z0-9]/g, "").slice(-16);

export async function sendInspection(key: string, draft: Draft, signature: string, onProgress: (text: string) => void = () => {}) {
  const all = [...PHOTO_SLOTS.map((s) => ({ slot: s.key as string, ref: draft.photos[s.key] })), ...draft.damagePhotos.map((ref) => ({ slot: DAMAGE_SLOT as string, ref }))];
  const uploaded = { ...draft.uploaded };
  for (const [n, p] of all.entries()) {
    onProgress(`Enviando fotos (${n + 1} de ${all.length})...`);
    if (uploaded[p.ref]) continue;
    const uri = await photoUri(p.ref);
    if (!uri) throw new ApiError(422, `A foto "${PHOTO_SLOTS.find((s) => s.key === p.slot)?.label ?? "de avaria"}" não está mais neste aparelho. Tire de novo.`);
    uploaded[p.ref] = await uploadImage("vistorias", `${draft.rentalId}/app/${draft.requestId}/${p.slot}_${n}_${photoTag(p.ref)}.jpg`, uri);
    await writeCache(key, { ...draft, uploaded });
  }
  onProgress("Registrando a vistoria...");
  await api("/api/tenant/inspections", {
    method: "POST",
    body: { requestId: draft.requestId, rentalId: draft.rentalId, kind: draft.kind, km: Number(draft.km), fuel: draft.fuel, items: INSPECTION_ITEMS.map((i) => ({ key: i.key, ok: draft.items[i.key].ok, note: draft.items[i.key].note })), photos: all.map((p) => ({ slot: p.slot, path: uploaded[p.ref] })), damages: draft.damages, notes: draft.notes, signature },
  });
  await removeCache(key);
  await dropPhotos(all.map((p) => p.ref));
}

let running: Promise<number> | null = null;
/** Envia o que ficou na fila desta conta. Um envio por vez; sem internet, para e espera a próxima oportunidade. */
export function flushInspections(owner: string): Promise<number> {
  return (running ??= (async () => {
    let sent = 0;
    for (const { key, draft } of await pendingInspections(owner)) {
      if (!draft.queued) continue;
      if ((await supabase.auth.getSession()).data.session?.user.id !== owner) break; // a conta mudou no meio do envio
      try { await sendInspection(key, draft, draft.queued.signature); sent++; } catch (e) {
        const status = e instanceof ApiError ? e.status : 0;
        if (status === 0 || status === 401 || status === 429 || status >= 500) break; // passageiro: continua na fila
        const now = (await readCache<Draft>(key)) ?? draft;
        await writeCache(key, { ...now, queued: undefined, problem: (e as Error).message });
      }
    }
    return sent;
  })().finally(() => { running = null; }));
}

/** Sair da conta: apaga rascunhos e fotos desta pessoa neste aparelho. */
export async function forgetInspections(owner: string) {
  for (const key of await keysOf(owner)) await removeCache(key);
  await dropOwner(owner);
}

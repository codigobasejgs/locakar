/**
 * Fotos ainda não enviadas, no navegador: IndexedDB deste site, separadas por conta. Não passam pelo cache do
 * service worker nem por endereço público. `blob:` do seletor morre ao recarregar; aqui a foto continua disponível.
 */
export const LOCAL = "foto:";
const open = () => new Promise<IDBDatabase>((ok, fail) => { const r = indexedDB.open("fe-fotos", 1); r.onupgradeneeded = () => r.result.createObjectStore("fotos"); r.onsuccess = () => ok(r.result); r.onerror = () => fail(r.error); });
async function store<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try { return await new Promise<T>((ok, fail) => { const tx = db.transaction("fotos", mode), r = run(tx.objectStore("fotos")); tx.oncomplete = () => ok(r.result); tx.onerror = tx.onabort = () => fail(tx.error ?? new Error("Sem espaço para guardar a foto.")); }); } finally { db.close(); }
}
const shown = new Map<string, string>();

/** Guarda a foto já comprimida e devolve a referência usada no rascunho. */
export async function keepPhoto(owner: string, id: string, uri: string) {
  const ref = `${LOCAL}${owner}/${id}`, blob = await (await fetch(uri)).blob();
  try { await store("readwrite", (s) => s.put(blob, ref)); } catch { throw new Error("Sem espaço neste aparelho para guardar a foto. Libere espaço e tente de novo."); }
  return ref;
}
export async function photoUri(ref: string) {
  if (!ref.startsWith(LOCAL)) return ref;
  if (!shown.has(ref)) { const blob = await store<Blob | undefined>("readonly", (s) => s.get(ref)).catch(() => undefined); if (!blob) return null; shown.set(ref, URL.createObjectURL(blob)); }
  return shown.get(ref)!;
}
export async function dropPhotos(refs: string[]) {
  for (const ref of refs.filter((r) => r.startsWith(LOCAL))) { const u = shown.get(ref); if (u) { URL.revokeObjectURL(u); shown.delete(ref); } await store("readwrite", (s) => s.delete(ref)).catch(() => {}); }
}
/** Todas as fotos de uma conta (sair da conta). */
export async function dropOwner(owner: string) {
  const keys = await store<IDBValidKey[]>("readonly", (s) => s.getAllKeys()).catch(() => [] as IDBValidKey[]);
  await dropPhotos(keys.map(String).filter((k) => k.startsWith(`${LOCAL}${owner}/`)));
}

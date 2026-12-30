/* eslint-disable @typescript-eslint/no-require-imports */
// Fila de vistoria do app do locatário: retomada, sem repetir envio, por conta e com recusa que exige correção.
const assert = require("node:assert/strict"), path = require("node:path"), fs = require("node:fs"), os = require("node:os"), { pathToFileURL } = require("node:url");
const app = path.join(__dirname, "../apps/locatario"), tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fila-"));
const stub = (name, code) => { const f = path.join(tmp, `${name}.mjs`); fs.writeFileSync(f, code); return f; };
const T = (globalThis.__fila = { store: new Map(), user: "ana", uploads: [], posts: [], net: "ok", photos: new Set(), dropped: [] });
const alias = {
  "@react-native-async-storage/async-storage": stub("storage", `const m = globalThis.__fila.store; export default { getItem: async (k) => m.get(k) ?? null, setItem: async (k, v) => void m.set(k, v), removeItem: async (k) => void m.delete(k), getAllKeys: async () => [...m.keys()], multiRemove: async (ks) => ks.forEach((k) => m.delete(k)) };`),
};
const api = stub("api", `const T = globalThis.__fila; export class ApiError extends Error { constructor(s, m) { super(m); this.status = s; } } export async function api(p, i) { if (T.net === "off") throw new ApiError(0, "Sem conexão."); if (T.net === "refuse") throw new ApiError(422, "Quilometragem menor que a da retirada."); T.posts.push(i.body); return { ok: true }; }`);
const upload = stub("upload", `const T = globalThis.__fila; export async function uploadImage(b, p, u) { if (T.net === "off" || (T.failAt && T.uploads.length === T.failAt)) { T.failAt = 0; throw new Error("rede"); } T.uploads.push(p); return p; }`);
const supa = stub("supabase", `export const supabase = { auth: { getSession: async () => ({ data: { session: globalThis.__fila.user ? { user: { id: globalThis.__fila.user } } : null } }) } };`);
const photos = stub("photos", `const T = globalThis.__fila; export const photoUri = async (r) => (T.photos.has(r) ? "file://" + r : null); export const dropPhotos = async (rs) => rs.forEach((r) => { T.photos.delete(r); T.dropped.push(r); }); export const dropOwner = async (o) => [...T.photos].filter((r) => r.startsWith("foto:" + o + "/")).forEach((r) => T.photos.delete(r));`);

(async () => {
  // Cópia dos dois arquivos reais com os vizinhos trocados pelos simulados.
  const svc = path.join(tmp, "services"); fs.mkdirSync(svc); fs.mkdirSync(path.join(tmp, "constants"));
  for (const f of ["inspectionQueue.ts", "cache.ts"]) fs.copyFileSync(path.join(app, "services", f), path.join(svc, f));
  fs.copyFileSync(path.join(app, "constants/tenant.ts"), path.join(tmp, "constants/tenant.ts"));
  for (const [n, f] of [["api", api], ["upload", upload], ["supabase", supa], ["photoStore", photos]]) fs.writeFileSync(path.join(svc, `${n}.ts`), `export * from ${JSON.stringify(pathToFileURL(f).href)};`);
  const jiti = require("jiti").createJiti(__filename, { alias, moduleCache: true }), q = await jiti.import(path.join(svc, "inspectionQueue.ts")), cache = await jiti.import(path.join(svc, "cache.ts")), { PHOTO_SLOTS, INSPECTION_ITEMS } = await jiti.import(path.join(tmp, "constants/tenant.ts"));
  const draft = (owner, id) => { const p = Object.fromEntries(PHOTO_SLOTS.map((s) => [s.key, `foto:${owner}/${id}-${s.key}`])); Object.values(p).forEach((r) => T.photos.add(r)); return { requestId: `req-${id}`, rentalId: `loc-${owner}`, kind: "return", km: "45230", fuel: "full", items: Object.fromEntries(INSPECTION_ITEMS.map((i) => [i.key, { ok: true, note: "" }])), photos: p, damagePhotos: [], damages: "", notes: "", uploaded: {}, queued: { at: "2026-12-28T12:00:00Z", signature: "M0 0" } }; };
  const key = q.draftKey("ana", "loc-ana", "return"), n = PHOTO_SLOTS.length;

  await cache.writeCache(key, draft("ana", "a1")); T.net = "off";
  assert.equal(await q.flushInspections("ana"), 0); assert.ok((await cache.readCache(key)).queued, "sem internet continua na fila");
  T.net = "ok"; T.failAt = 3; assert.equal(await q.flushInspections("ana"), 0, "queda no meio");
  assert.equal(Object.keys((await cache.readCache(key)).uploaded).length, 3);
  const [x, y] = await Promise.all([q.flushInspections("ana"), q.flushInspections("ana")]); assert.deepEqual([x, y], [1, 1], "duas tentativas juntas viram um envio");
  assert.equal(T.uploads.length, n, "nenhuma foto sobe duas vezes"); assert.equal(T.posts.length, 1); assert.equal(T.posts[0].photos.length, n); assert.equal(T.posts[0].km, 45230);
  assert.equal(await cache.readCache(key), null); assert.equal(T.photos.size, 0, "fotos locais apagadas depois do envio");

  // Recusa definitiva sai da fila e explica; foto sumida também
  await cache.writeCache(key, draft("ana", "a2")); T.net = "refuse"; await q.flushInspections("ana");
  let d = await cache.readCache(key); assert.equal(d.queued, undefined); assert.match(d.problem, /Quilometragem/); assert.equal(T.photos.size, n, "recusada mantém as fotos");
  T.net = "ok"; d = draft("ana", "a3"); T.photos.delete(d.photos[PHOTO_SLOTS[0].key]); await cache.writeCache(key, d); await q.flushInspections("ana"); assert.match((await cache.readCache(key)).problem, /Tire de novo/);

  // Outra pessoa no mesmo aparelho: não vê, não envia; sessão vencida não apaga; sair apaga só o próprio
  await cache.writeCache(q.draftKey("bia", "loc-bia", "return"), draft("bia", "b1")); T.posts.length = 0;
  assert.equal((await q.pendingInspections("ana")).every((p) => p.draft.rentalId === "loc-ana"), true);
  assert.equal(await q.flushInspections("bia"), 0); assert.equal(T.posts.length, 0, "fila de outra conta não usa a sessão atual");
  await cache.writeCache("summary", { x: 1 }); await cache.clearCache(); assert.equal(await cache.readCache("summary"), null); assert.equal((await q.pendingInspections("bia")).length, 1);
  await q.forgetInspections("ana"); assert.equal((await q.pendingInspections("ana")).length, 0); assert.equal((await q.pendingInspections("bia")).length, 1); assert.ok([...T.photos].every((r) => r.startsWith("foto:bia/")));
  T.user = "bia"; assert.equal(await q.flushInspections("bia"), 1);
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log("✓ fila de vistoria do aplicativo ok");
})().catch((e) => { console.error(e); process.exit(1); });

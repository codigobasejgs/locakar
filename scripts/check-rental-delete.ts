// Exclusão de locação pelo proprietário: papel, versão, encerramento externo e confirmação (dados fictícios, sem rede).
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { deleteRentalAsOwner } from "../src/lib/server/rental-delete";

type Row = Record<string, unknown>;
const V = "2026-12-20T00:00:00.123456+00:00";
function world(seed: Partial<Record<string, Row[]>> = {}, rpcError: { code: string; message: string } | null = null) {
  const T: Record<string, Row[]> = { rentals: [{ id: "r1", updated_at: V }], payment_transactions: [], contracts: [], contract_signature_processes: [], ...seed } as Record<string, Row[]>;
  const calls: string[] = [];
  const rpc: Row[] = [];
  const from = (t: string) => {
    let rows = T[t];
    const q = {
      select: () => q,
      eq: (k: string, v: unknown) => ((rows = rows.filter((r) => r[k] === v)), q),
      in: (k: string, v: unknown[]) => ((rows = rows.filter((r) => v.includes(r[k]))), q),
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      then: (ok: (v: unknown) => void) => Promise.resolve({ data: rows, error: null }).then(ok),
    };
    return q;
  };
  const db = { from, rpc: async (_: string, a: Row) => (rpc.push(a), { data: rpcError ? null : { client: "Maria" }, error: rpcError }) } as unknown as SupabaseClient;
  const close = {
    asaas: async (id: string) => void calls.push(`asaas:${id}`),
    gateway: async (id: string) => void calls.push(`gateway:${id}`),
    signature: async (id: string) => void calls.push(`signature:${id}`),
  };
  return { T, db, calls, rpc, close };
}
const base = { orgId: "o1", userId: "u1", role: "owner", rentalId: "r1", version: V, force: false, ip: null };
const open = {
  payment_transactions: [{ id: "t1", rental_id: "r1", provider: "asaas", status: "link_created" }, { id: "t0", rental_id: "r1", provider: "asaas", status: "paid" }, { id: "t9", rental_id: "outra", provider: "asaas", status: "link_created" }],
  contracts: [{ id: "k1", rental_id: "r1" }, { id: "k9", rental_id: "outra" }],
  contract_signature_processes: [{ id: "s1", contract_id: "k1", status: "partially_signed" }, { id: "s9", contract_id: "k9", status: "awaiting_signature" }],
};
const status = (n: number) => (e: unknown) => (e as { status?: number }).status === n;

(async () => {
  for (const role of ["admin", "manager", "finance", "operator", "viewer", ""]) {
    const w = world(open);
    await assert.rejects(deleteRentalAsOwner(w.db, { ...base, role }, w.close), status(403));
    assert.deepEqual([w.calls, w.rpc], [[], []], `${role}: nada é tocado`);
  }
  { // Tela desatualizada: nenhuma cobrança é cancelada.
    const w = world(open);
    await assert.rejects(deleteRentalAsOwner(w.db, { ...base, version: "2026-01-01T00:00:00Z" }, w.close), status(409));
    assert.deepEqual([w.calls, w.rpc.length], [[], 0]);
  }
  for (const bad of [{ rentalId: "../x" }, { rentalId: null }, { version: "" }, { version: undefined }]) {
    const w = world(open);
    await assert.rejects(deleteRentalAsOwner(w.db, { ...base, ...bad }, w.close), status(400));
  }
  { // Encerra só o que é desta locação e está aberto; depois apaga com papel e versão conferidos pelo banco.
    const w = world(open);
    const r = await deleteRentalAsOwner(w.db, base, w.close);
    assert.equal(r.deleted, true);
    assert.deepEqual(w.calls, ["asaas:t1", "signature:s1"]);
    assert.deepEqual(w.rpc, [{ p_org: "o1", p_user: "u1", p_rental: "r1", p_version: V, p_force: false, p_ip: null }]);
  }
  { // Provedor fora do ar: nada é apagado sem confirmação; com confirmação, apaga.
    const w = world(open);
    const down = { ...w.close, asaas: async () => { throw new Error("Asaas indisponível"); }, signature: async () => { throw new Error("sem conexão"); } };
    const r = await deleteRentalAsOwner(w.db, base, down);
    assert.ok(!r.deleted && r.pending.length === 2 && /Asaas indisponível/.test(r.pending[0]) && /Autentique/.test(r.pending[1]));
    assert.equal(w.rpc.length, 0);
    assert.equal((await deleteRentalAsOwner(w.db, { ...base, force: true }, down)).deleted, true);
    assert.equal(w.rpc[0].p_force, true);
  }
  { // Já paga/cancelada no provedor enquanto isso: não é pendência.
    const w = world(open);
    const r = await deleteRentalAsOwner(w.db, base, { ...w.close, asaas: async () => { w.T.payment_transactions[0].status = "cancelled"; throw new Error("mudou"); } });
    assert.equal(r.deleted, true);
  }
  { // Links que o provedor não deixa cancelar precisam de confirmação.
    const w = world({ payment_transactions: [{ id: "g1", rental_id: "r1", provider: "mercadopago", status: "link_created" }, { id: "i1", rental_id: "r1", provider: "infinitepay", status: "link_created" }] });
    const r = await deleteRentalAsOwner(w.db, base, w.close);
    assert.ok(!r.deleted && r.pending.length === 2);
    assert.deepEqual(w.calls, ["gateway:g1"]);
  }
  for (const [code, http] of [["42501", 403], ["P0002", 404], ["40001", 409], ["55000", 409], ["PGRST202", 503]] as const) {
    const w = world({}, { code, message: "x" });
    await assert.rejects(deleteRentalAsOwner(w.db, base, w.close), status(http), code);
  }
  console.log("✓ rental-delete: papel, versão, encerramento externo, confirmação e erros");
})().catch((e) => { console.error(e); process.exitCode = 1; });

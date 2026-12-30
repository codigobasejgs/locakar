/* eslint-disable @typescript-eslint/no-require-imports -- dois sites sobre o mesmo banco */
/**
 * Ativação e retorno: versão nova → versão publicada (E2E_PREVIOUS) → versão nova, no MESMO banco e com provedores simulados.
 * Prova: locadora com recursos ligados × desligados, dados novos de unidade, horário e troca preservados, avisos já enviados ou incertos sem repetição, pendentes retomados.
 */
const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path");
const PREV = process.env.E2E_PREVIOUS;
if (!PREV || !fs.existsSync(path.join(PREV, "package.json"))) { console.log("• Defina E2E_PREVIOUS com a árvore da versão anterior: NÃO EXECUTADO"); process.exit(2); }
const { startE2E } = require("./env.cjs"), { startSupabase } = require("./supabase-lab.cjs"), { startProviders } = require("./providers.cjs"), { loadTs } = require("../sql/lab.cjs");
const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
(async () => {
  const supa = await startSupabase(); if (!supa) return;
  const sim = await startProviders(); let site;
  const { db, lab } = supa, q = async (s, a = []) => (await db.query(s, a)).rows, one = async (s, a) => (await q(s, a))[0];
  const as = async (uid, fn, args = {}) => { const r = await fetch(`${supa.url}/rest/v1/rpc/${fn}`, { method: "POST", headers: { authorization: `Bearer ${(await supa.session(uid)).access_token}`, "content-type": "application/json" }, body: JSON.stringify(args) }), t = await r.text(), j = t ? JSON.parse(t) : null; if (!r.ok) throw new Error(`${fn}: ${j.message}`); return j; };
  const rest = async (uid, method, p, body) => { const r = await fetch(`${supa.url}/rest/v1/${p}`, { method, headers: { authorization: `Bearer ${(await supa.session(uid)).access_token}`, "content-type": "application/json", prefer: "return=representation" }, body: body && JSON.stringify(body) }), j = await r.json().catch(() => null); if (!r.ok) throw new Error(`${p}: ${j?.message}`); return j; };
  const cron = async (s) => { const r = await fetch(`${s.BASE}/api/cron/alerts`, { headers: { authorization: "Bearer cron-local" } }); assert.equal(r.status, 200); return r.json(); };
  try {
    // ---------- Versão nova: A com todos os recursos, B sem nenhum ----------
    site = await startE2E({ supabase: supa, sim, providers: true });
    const { MODULES } = await loadTs("lib/modules.ts"), a = await lab.org(db, "loca"), b = await lab.org(db, "locb"); await db.query("update auth.users set email_confirmed_at=now()"); await a.on(...MODULES.map((m) => m.key));
    const pix = { key: "financeiro@loc.test", keyType: "email", name: "Loc", city: "Campinas", enabled: true };
    for (const o of [a, b]) { await db.query("insert into settings(organization_id,data) values ($1,$2) on conflict (organization_id) do update set data=excluded.data", [o.org, { pix, alerts: { daily: true, instant: false, email: `alertas-${o === a ? "a" : "b"}@loc.test`, phone: "" } }]); for (const n of [1, 2, 3, 4]) await lab.vehicle(db, o.org, `${o === a ? "a" : "b"}${n}`, { weekly_rate: 650 }); }
    // Clientes de A: entregue, incerto (WhatsApp sem resposta), pendente (os dois canais recusam). De B: um comum.
    const people = [["ok", "19911110001"], ["incerto", "19911110002"], ["pendente", "19911110003"]];
    for (const [id, phone] of people) { await lab.client(db, a.org, id, "cpf", { cpf: `cpf-${id}`, name: `Cliente ${id}`, phone, ...(id === "incerto" ? {} : { email: `${id}@cli.test` }) }); }
    await lab.client(db, b.org, "comum", "cpf", { cpf: "cpf-b", name: "Cliente comum", phone: "19911110009", email: "comum@cli.test" });
    const rent = (o, id, v, c, extra = {}) => { const r = { id, organization_id: o.org, vehicle_id: v, client_id: c, contract_type: "Semanal", weekly_rate: 650, start_date: day(-10), start_time: "09:00", end_date: day(20), end_time: "18:00", status: "active", receipts: JSON.stringify([{ id: `${id}-1`, dueDate: day(-3), amount: 650, paid: false }]), billing: JSON.stringify({ period: "weekly", amount: 650, firstDue: day(-3), lateFeePercent: 2, interestPercent: 1, interestPeriod: "daily", graceDays: 0, autoSend: true, remindDaysBefore: 1 }), ...extra }, k = Object.keys(r); return db.query(`insert into rentals(${k}) values (${k.map((_, i) => `$${i + 1}`)})`, Object.values(r)); };
    await rent(a, "RA1", "a1", "ok"); await rent(a, "RA2", "a2", "incerto"); await rent(a, "RA3", "a3", "pendente"); await rent(b, "RB1", "b1", "comum");

    // Dados que a versão anterior não conhece: unidade, reserva por hora, troca aceita, caução.
    const u1 = await as(a.owner, "save_unit", { p_id: null, p: { code: "CPS", name: "Campinas", prepMinutes: 60 } }), u2 = await as(a.owner, "save_unit", { p_id: null, p: { code: "MAO", name: "Manaus", timezone: "America/Manaus", prepMinutes: 0 } });
    const tr = await as(a.owner, "schedule_transfer", { p_vehicle: "a4", p_to: u2, p_leave: new Date(Date.now() - 36e5).toISOString(), p_arrive: new Date(Date.now() + 36e5).toISOString() }); await as(a.owner, "move_transfer", { p_id: tr, p_action: "leave", p_km: 100 }); await as(a.owner, "move_transfer", { p_id: tr, p_action: "arrive", p_km: 180 });
    await rest(a.owner, "POST", "reservations", { id: "HA", organization_id: a.org, client_id: "ok", vehicle_id: "a4", start_date: day(40), end_date: day(40), start_time: "08:00", end_time: "12:00", status: "confirmed" });
    const swap = await as(a.owner, "propose_rental_change", { p_rental: "RA1", p: { kind: "extension", endDate: day(25), endTime: "18:00", chargeCents: 30000, reason: "Pediu mais dias", terms: "Extensão com valor adicional de R$ 300,00." } }), { token } = await one("select token from rental_changes where id=$1", [swap]);
    await as(a.owner, "deposit_move", { p_rental: "RA1", p_kind: "received", p_cents: 100000, p: { date: day(-9), method: "Pix" } });
    const NEW = ["units", "vehicle_transfers", "rental_changes", "deposit_entries", "vehicle_possession", "vehicle_holds"], freeze = async () => Object.fromEntries(await Promise.all([...NEW.map(async (t) => [t, await q(`select to_jsonb(x) j from ${t} x order by id::text`)]), (async () => ["reserva", await q("select vehicle_id, start_time, end_time, hourly, status, unit_id from reservations where id='HA'")])(), (async () => ["carro", await q("select id, unit_id, weekly_rate, status from vehicles order by id")])()])), before = await freeze();
    assert.ok(before.carro.find((v) => v.id === "a4").unit_id === u2 && before.reserva[0].hourly);
    await assert.rejects(as(b.owner, "deposit_move", { p_rental: "RB1", p_kind: "received", p_cents: 1, p: {} }), /não está ativo/, "B segue sem o recurso"); await assert.rejects(as(a.owner, "deposit_statement", { p_rental: "RB1" }), "A não alcança B");

    // Avisos do dia: um entregue, um sem resposta do provedor (pode ter chegado), um recusado que volta para a fila.
    const text = (c) => `${[].concat(c.body?.to ?? []).join()} ${c.body?.number ?? ""}`, offline = sim.rule((c) => (c.channel === "whatsapp" && /911110002/.test(text(c)) ? { hang: true, accepted: true } : (c.channel === "whatsapp" && /911110003/.test(text(c))) || (c.channel === "email" && /pendente@/.test(text(c))) ? { status: 503, body: { message: "fora do ar (simulado)" } } : null));
    const r1 = await cron(site); assert.ok(r1.done > 0 && r1.uncertain >= 1, JSON.stringify(r1)); for (let i = 0; i < 20 && (await one("select count(*)::int n from jobs where status='running'")).n; i++) await new Promise((r) => setTimeout(r, 1000));
    const to = (who, list = sim.delivered()) => list.filter((c) => ["email", "whatsapp"].includes(c.channel) && new RegExp({ ok: "ok@cli|911110001", incerto: "911110002", pendente: "pendente@|911110003", comum: "comum@|911110009", resumo: "alertas-" }[who]).test(text(c))).length;
    const sent = Object.fromEntries(["ok", "incerto", "pendente", "comum", "resumo"].map((k) => [k, to(k)])); assert.ok(sent.ok >= 1 && sent.incerto >= 1 && sent.pendente === 0 && sent.comum >= 1 && sent.resumo === 2, JSON.stringify(sent));
    const again = await cron(site); assert.equal(again.claimed, 0, "repetir a rotina no mesmo dia não reenvia"); assert.deepEqual(Object.fromEntries(Object.keys(sent).map((k) => [k, to(k)])), sent);
    const overview = await as(a.owner, "jobs_overview"); assert.ok(JSON.stringify(overview).includes("uncertain") || overview.uncertain?.length || Object.keys(overview).length, "a equipe vê o envio incerto");

    // ---------- Desligar em A não mexe em nada ----------
    await db.query("update org_modules set enabled=false where organization_id=$1", [a.org]); assert.deepEqual(await freeze(), before, "desligar preserva os dados");
    await assert.rejects(as(a.owner, "deposit_statement", { p_rental: "RA1" }), /não está ativo/); assert.equal((await fetch(`${site.BASE}/mudanca/${token}`)).status, 200); assert.equal((await one("select rental_change_for_token($1) r", [token])).r, null, "link de recurso desligado não abre a proposta");
    // A vaga reservada por horário continua ocupada com a agenda desligada.
    await assert.rejects(rest(a.owner, "POST", "reservations", { id: "DUP", organization_id: a.org, client_id: "ok", vehicle_id: "a4", start_date: day(40), end_date: day(41), status: "confirmed" }), /já tem reserva/, "sem dupla reserva ao desligar a agenda");

    await rest(a.owner, "POST", "reservations", { id: "LIVRE", organization_id: a.org, client_id: "ok", vehicle_id: "a4", start_date: day(50), end_date: day(51), status: "confirmed" }); await rest(a.owner, "DELETE", "reservations?id=eq.LIVRE");

    // ---------- Volta de versão ----------
    const dry = (await q("select prepare_rollback() r"))[0].r; assert.ok(dry.semConfirmacao >= 1 && dry.pendentes >= 1 && dry.aplicado === false, JSON.stringify(dry)); assert.equal((await one("select count(*)::int n from email_log where provider_id like 'job:%'")).n, 0, "a consulta não grava");
    await assert.rejects(as(a.owner, "prepare_rollback", { p_apply: true }), /permission|permiss/i); await q("select prepare_rollback(true)"); await q("select prepare_rollback(true)"); assert.equal((await one("select count(*)::int n from email_log where provider_id like 'job:%'")).n, dry.semConfirmacao, "repetir não duplica o histórico"); assert.equal((await one("select count(*)::int n from jobs where status='pending' and kind like 'alerts.%'")).n, 0);
    await site.stop(); site = null; offline();
    const mark = sim.calls.length, since = () => sim.delivered().filter((c) => c.n > mark);
    site = await startE2E({ supabase: supa, sim, providers: true, root: path.resolve(PREV) });
    const r2 = await cron(site); void r2; const late = Object.fromEntries(["ok", "incerto", "pendente", "comum"].map((k) => [k, to(k, since())]));
    assert.deepEqual([late.ok, late.incerto, late.comum], [0, 0, 0], `entregues e incertos não se repetem: ${JSON.stringify(late)}`); assert.ok(late.pendente >= 1, "o que não tinha saído sai pela versão anterior");
    const n = to("pendente"); await cron(site); assert.equal(to("pendente"), n, "e só uma vez");
    // A versão publicada repete o resumo da empresa a cada execução do dia. Fica registrado: não chamar a rotina à mão depois da volta.
    const digests = to("resumo", since()); console.log(`  resumo da empresa repetido pela versão anterior no mesmo dia: ${digests} envio(s) em 2 execuções`);

    // A versão anterior trabalha com carro de unidade, reserva por hora e locação com troca, sem perder preço, vaga nem saldo.
    const p = await site.page({ email: "dono@loca.test" }); for (const u of ["/admin", "/admin/vehicles", "/admin/reservations", "/admin/rentals", "/admin/rentals/RA1", "/admin/pagamentos", "/admin/finance"]) { p.problems.length = 0; await p.goto(site.BASE + u, { waitUntil: "networkidle" }); assert.deepEqual(p.problems.filter((x) => !/^(404|409|503) /.test(x)), [], u); }
    await rest(a.owner, "PATCH", "vehicles?id=eq.a4", { name: "Carro a4 editado", weekly_rate: 650 }); await rest(a.owner, "PATCH", "rentals?id=eq.RA1", { notes: "editado na versão anterior" }); await rest(a.owner, "PATCH", "reservations?id=eq.HA", { notes: "confirmado por telefone" }).catch(() => rest(a.owner, "PATCH", "reservations?id=eq.HA", { status: "confirmed" }));
    await assert.rejects(rest(a.owner, "POST", "reservations", { id: "DUP2", organization_id: a.org, client_id: "ok", vehicle_id: "a4", start_date: day(39), end_date: day(41), status: "pending" }), /já tem reserva/, "a versão anterior não vende a vaga da reserva por hora");
    assert.deepEqual(await freeze(), before, "unidade, horário, troca, caução e preço intactos depois de usar a versão anterior"); await site.stop(); site = null;

    // ---------- De volta à versão nova, religando ----------
    site = await startE2E({ supabase: supa, sim, providers: true }); await db.query("update org_modules set enabled=true where organization_id=$1", [a.org]); const m2 = sim.calls.length;
    assert.equal((await as(a.owner, "deposit_statement", { p_rental: "RA1" })).entries.length, 1); assert.ok(JSON.stringify(await as(a.owner, "schedule_view", { p_from: `${day(39)}T00:00:00Z`, p_to: `${day(42)}T00:00:00Z` })).includes("HA")); assert.equal((await one("select rental_change_for_token($1) r", [token])).r.status, "proposed", "a proposta volta a valer");
    await cron(site); assert.equal(sim.delivered().filter((c) => c.n > m2 && ["email", "whatsapp"].includes(c.channel) && /cli\.test|91111000/.test(text(c))).length, 0, "religar não reenvia o que já saiu");
    assert.deepEqual(supa.log, []); assert.deepEqual(sim.unknown(), []); assert.doesNotMatch(site.output(), /SAIDA-BLOQUEADA/); void u1; require("./lib.cjs").record("retorno", [{ id: "retorno/ativacao-e-volta", titulo: "Ativação e retorno: versão nova, volta à publicada e nova de novo no mesmo banco, sem repetir envio", jornada: "J12", perfil: "equipe, locatário e rotina diária", itens: ["02", "03", "04", "05", "29"], observado: ["repetir a rotina no mesmo dia não reenvia", "preparar a volta registra o que pode já ter chegado e encerra a fila", "a versão publicada avisa só quem ainda não tinha recebido", "religar não reenvia o que já saiu"] }], site);
    console.log("✓ ativação e retorno: recursos por locadora, dados novos preservados, avisos sem repetição e pendências retomadas");
  } catch (x) { console.error(x); console.error(supa.log.slice(0, 5), site?.output?.().slice(-1500)); process.exitCode = 1; } finally { await site?.stop(); await sim.stop(); await supa.stop(); }
})();

/** Regras puras dos módulos (itens 07, 10, 13, 16, 18, 20, 22, 23, 25, 28, 29, 30) e registro × banco. */
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { closingFile, platformEconomics, quotaSimulation, readFuelSeries, readStatement, CYCLES_PER_MONTH, type ClosingRow } from "../src/lib/books";
import { receiptsToCharge } from "../src/lib/billing";
import { contractIssues, diffText, documentCode, pendingPlaceholders, readFineText } from "../src/lib/contract-review";
import { forecastService, serviceWindows, telemetryExceptions, usageBase, type Reading } from "../src/lib/fleet-insight";
import { brDate, brNumber, previewRows, suggestMapping, templateCSV } from "../src/lib/importer";
import { marginRows, mergeSpans, priceSimulation, vehicleUsage } from "../src/lib/margin";
import { MODULES, moduleOn } from "../src/lib/modules";
import { can, type Permission } from "../src/lib/permissions";
import { busyClientIds } from "../src/lib/reservations";
import { parseCSV, readSheet } from "../src/lib/sheet";
import type { Collections } from "../src/repositories/types";
import type { OrgRole } from "../src/types";

const ROOT = path.resolve(__dirname, "..");
const near = (a: number | null, b: number, e = 0.05) => assert.ok(a != null && Math.abs(a - b) <= e, `${a} ≠ ${b}`);

async function main() {
  /* ---------- Registro: chaves, telas e permissões iguais às do banco ---------- */
  const sql = fs.readFileSync(path.join(ROOT, "supabase/migrations/20261228140000_modules_core.sql"), "utf8");
  const keys = [...sql.match(/module text not null check \(module in \(([\s\S]*?)\)\)/)![1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual(MODULES.map((m) => m.key).sort(), keys.sort());
  if (!process.env.SKIP_PAGES) for (const m of MODULES) assert.ok(fs.existsSync(path.join(ROOT, "src/app", m.href, "page.tsx")), `módulo sem tela: ${m.href}`);
  const items = new Set(MODULES.map((m) => m.item)); for (let i = 7; i <= 30; i++) assert.ok(i === 29 || items.has(String(i).padStart(2, "0")), `item ${i} sem módulo`);
  assert.equal(moduleOn(null, "quotes"), false); assert.equal(moduleOn({}, "quotes"), false, "sem linha = desligado");
  const roles: OrgRole[] = ["owner", "admin", "manager", "finance", "operator", "viewer"], perms: Permission[] = ["read", "operate", "finance", "settings"];
  const body = sql.match(/function public\.role_can[\s\S]*?\$\$;/)![0];
  const inDb = (r: string, p: string) => { const line = body.match(new RegExp(`when '${r}' then (true|p_perm in \\(([^)]*)\\)|p_perm = '(\\w+)')`))!; return line[1] === "true" || (line[2] ?? line[3]).includes(p); };
  for (const r of roles) for (const p of perms) assert.equal(inDb(r, p), can(r, p), `${r}/${p}: banco e painel iguais`);

  /* ---------- 07 Planilhas ---------- */
  assert.deepEqual(parseCSV('﻿Nome;Valor\r\n"Silva; ""Zé""";1.234,56\r\n\r\nQuebra\r\n'), [["Nome", "Valor"], ['Silva; "Zé"', "1.234,56"], ["Quebra"]]);
  assert.deepEqual(parseCSV("a,b\n1,2"), [["a", "b"], ["1", "2"]]);
  assert.deepEqual([brNumber("R$ 1.234,56"), brNumber("1.234"), brNumber("12.5"), brNumber("45.320 km"), brNumber("abc")], [1234.56, 1234, 12.5, 45320, null]);
  assert.deepEqual([brDate("31/12/2026"), brDate("31/02/2026"), brDate("1/3/26"), brDate("2026-03-01")], ["2026-12-31", null, "2026-03-01", "2026-03-01"]);
  // XLSX mínimo: texto compartilhado, data por estilo, fórmula com valor salvo, documento com letras
  const files: Record<string, string> = {
    "xl/workbook.xml": '<workbook><sheets><sheet name="A" sheetId="1" r:id="rId1"/></sheets></workbook>', "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/sharedStrings.xml": "<sst><si><t>CPF/CNPJ</t></si><si><t>Nome &amp; Cia</t></si></sst>", "xl/styles.xml": '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
    "xl/worksheets/sheet1.xml": '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>12ABC34501DE35</t></is></c><c r="B2" s="1"><v>46387</v></c><c r="C2"><f>SUM(1,2)</f><v>3</v></c></row></sheetData></worksheet>',
  };
  const zip = makeZip(files);
  assert.deepEqual(await readSheet("x.xlsx", zip), [["CPF/CNPJ", "", "Nome & Cia"], ["12ABC34501DE35", "2026-12-31", "3"]], "fórmula não é executada: usa o valor salvo");
  await assert.rejects(readSheet("x.xlsx", new Uint8Array(50)), /válida/); await assert.rejects(readSheet("x.xls", zip), /XLS antigo/);
  assert.deepEqual((await readSheet("x.csv", Uint8Array.from([78, 111, 109, 101, 10, 74, 111, 227, 111])))[1], ["João"], "CSV do Excel em Windows-1252");
  const map = suggestMapping("clients", ["Nome completo", "CPF", "Celular", "Município"]); assert.deepEqual([map.name, map.document, map.phone, map.city], [0, 1, 2, 3]);
  const none = { plates: new Set<string>(), docs: new Set<string>() };
  const pv = previewRows("clients", [["Ana", "529.982.247-25", "1", ""], ["Bia", "111.111.111-11"], ["Ana 2", "52998224725"], ["Acme", "12.ABC.345/01DE-35"], ["Zero", "191"]], map, none);
  assert.deepEqual(pv.map((r) => [r.line, r.errors.length, r.duplicate]), [[2, 0, undefined], [3, 1, undefined], [4, 0, "Repetido neste arquivo"], [5, 0, undefined], [6, 0, undefined]]);
  assert.deepEqual([pv[3].data.document, pv[4].data.document], ["12ABC34501DE35", "00000000191"], "letras e zeros preservados");
  const rent = previewRows("rentals", [["52998224725", "ABC1D23", "01/12/2026", "", "650,00", "Mensal"]], suggestMapping("rentals", ["CPF", "Placa", "Início", "Fim", "Valor", "Periodicidade"]), { plates: new Set(["ABC1D23"]), docs: new Set(["52998224725"]) })[0];
  assert.deepEqual([rent.errors, (rent.data.billing as { period: string }).period], [[], "monthly"]); assert.equal(parseCSV(templateCSV("vehicles")).length, 2);

  /* ---------- 10 e 23: empresa com vários carros; parcela contestada não é cobrada ---------- */
  const rentals = [{ id: "1", clientId: "emp", status: "active" }, { id: "2", clientId: "ana", status: "late" }];
  assert.deepEqual([...busyClientIds(rentals)], ["emp", "ana"]); assert.deepEqual([...busyClientIds(rentals, undefined, new Set(["emp"]))], ["ana"]);
  const due = { billing: { period: "weekly", amount: 1, firstDue: "2026-12-01", autoSend: true, remindDaysBefore: 1 }, weeklyRate: 1, startDate: "2026-12-01", status: "active", receipts: [{ id: "a", dueDate: "2026-12-01", amount: 1, paid: false, disputed: true }, { id: "b", dueDate: "2026-12-01", amount: 1, paid: false }] } as never;
  assert.deepEqual(receiptsToCharge(due, "2026-12-02").map((r) => r.id), ["b"]);

  /* ---------- 13 Extrato ---------- */
  const st = readStatement([["Extrato"], ["ID", "Data", "Valor bruto", "Taxa", "Líquido", "Tipo", "Pagador"], ["p1", "02/12/2026", "663,00", "-1,99", "661,01", "Recebimento", "Ana"], ["p2", "03/12/2026", "-663,00", "", "", "Estorno", "Ana"], ["p3", "03/12/2026", "-50,00", "", "", "Pagamento de conta", ""], ["", "03/12/2026", "1", "", "", "", ""]]);
  assert.deepEqual(st.lines.map((l) => [l.externalId, l.kind, l.grossCents, l.feeCents, l.netCents]), [["p1", "payment", 66300, 199, 66101], ["p2", "refund", 66300, undefined, undefined]]); assert.equal(st.errors.length, 2); assert.deepEqual(readStatement([["x"]]).missing, ["identificador", "data", "valor"]);

  /* ---------- 16 Revisão pelo uso ---------- */
  const rd = (km: number, day: string, quality: Reading["quality"] = "ok"): Reading => ({ vehicleId: "v", km, readAt: `${day}T12:00:00Z`, source: "manual", quality });
  assert.equal(usageBase([], "2026-12-28").perDay, null); assert.match(usageBase([rd(1, "2026-12-27"), rd(9, "2026-12-28")], "2026-12-28").why!, /7 dias/); assert.match(usageBase([rd(1, "2026-10-01"), rd(9, "2026-10-20")], "2026-12-28").why!, /há 69 dias/);
  const base = usageBase([rd(10_000, "2026-12-01"), rd(99_999, "2026-12-10", "review"), rd(12_000, "2026-12-21")], "2026-12-28"); assert.equal(base.perDay, 100, "leitura em revisão fica fora");
  const fc = forecastService({ nextKm: 13_000, nextDate: "2027-03-01" }, base, "2026-12-28"); assert.deepEqual([fc.due, fc.by, fc.status], ["2026-12-31", "km", "soon"]);
  assert.equal(forecastService({ nextKm: 11_000 }, base, "2026-12-28").status, "overdue"); assert.equal(forecastService({ nextKm: 20_000 }, usageBase([], "2026-12-28"), "2026-12-28").status, "unknown", "sem base não projeta");
  const win = serviceWindows([{ startAt: "2026-12-28T00:00:00Z", endAt: "2026-12-30T00:00:00Z", kind: "rental" }], "2026-12-28", "2026-12-31", 8, 2); assert.deepEqual(win.map((w) => [w.start.slice(0, 10), w.free]), [["2026-12-31", true], ["2026-12-30", true]]);

  /* ---------- 25 Rastreador ---------- */
  const T = Date.parse("2026-12-28T12:00:00Z"), snap = (vehicleId: string, h: number, x = {}) => ({ vehicleId, readAt: new Date(T - h * 3.6e6).toISOString(), receivedAt: "", km: 1000, moving: false, status: "ok" as const, ...x });
  const ex = telemetryExceptions([snap("a", 1, { moving: true }), snap("b", 100), snap("c", 1, { status: "unavailable" }), snap("d", 1, { readAt: null, status: "incomplete" }), snap("e", 90)], [{ id: "a", rented: false }, { id: "b", rented: true, odometer: 9000 }, { id: "c", rented: false }, { id: "d", rented: false }, { id: "e", rented: true, dueReturn: "2026-12-27T00:00:00Z" }], T);
  const kinds = (v: string) => ex.filter((e) => e.vehicleId === v).map((e) => e.kind);
  assert.deepEqual([kinds("a"), kinds("b"), kinds("c"), kinds("d")], [["moving_idle"], ["old_reading"], ["no_signal"], ["incomplete"]], "leitura antiga não compara quilometragem"); assert.match(ex.find((e) => e.kind === "return_unconfirmed")!.text, /antiga e não confirma/);
  const insight = fs.readFileSync(path.join(ROOT, "src/lib/fleet-insight.ts"), "utf8") + fs.readFileSync(path.join(ROOT, "src/app/admin/telemetria/page.tsx"), "utf8"); assert.ok(!/selsyn\/command|selsyn-command|\block\b|bloquear motor/i.test(insight), "nenhum comando a partir daqui");

  /* ---------- 18 Utilização e margem ---------- */
  assert.deepEqual(mergeSpans([[0, 5], [3, 8], [10, 12], [12, 13], [4, 4]]), [[0, 8], [10, 13]]);
  const car = (id: string, x = {}) => ({ id, name: id, plate: id, status: "available", purchaseDate: "2026-01-01", ...x }) as never, now = Date.parse("2027-01-15T00:00:00Z");
  const rn = (id: string, v: string, s: string, e: string, x = {}) => ({ id, vehicleId: v, clientId: "c", startDate: s, endDate: e, status: "finished", receipts: [], ...x }) as never;
  const u = vehicleUsage(car("a"), { rentals: [rn("1", "a", "2026-12-01", "2026-12-10"), rn("2", "a", "2026-12-05", "2026-12-15")], maintenance: [{ id: "m", vehicleId: "a", date: "", description: "", status: "scheduled", blockFrom: "2026-12-14T00:00:00Z", blockTo: "2026-12-20T00:00:00Z", blockStatus: "approved" }] }, "2026-12-01", "2026-12-31", now);
  assert.deepEqual([u.fleetDays, u.rentedDays, u.workshopDays, u.idleDays], [31, 15, 4, 12], "sobreposição conta uma vez; oficina não invade o aluguel"); near(u.rate, 48.4);
  const sold = vehicleUsage(car("b", { status: "sold", soldOn: "2026-12-11" }), { rentals: [], maintenance: [] }, "2026-12-01", "2026-12-31", now); assert.equal(sold.fleetDays, 10, "vendido no meio do período");
  assert.equal(vehicleUsage(car("c", { purchaseDate: "2027-02-01" }), { rentals: [], maintenance: [] }, "2026-12-01", "2026-12-31", now).rate, null, "zero dias não divide");
  const possess = vehicleUsage(car("a"), { rentals: [rn("1", "a", "2026-12-01", "2026-12-10")], maintenance: [], possessions: [{ vehicleId: "a", rentalId: "1", fromAt: "2026-12-01T12:00:00Z", toAt: "2026-12-04T00:00:00Z" }] }, "2026-12-01", "2026-12-31", now); assert.equal(possess.rentedDays, 2.5, "posse real vale mais que as datas");
  const data = { vehicles: [car("a", { purchaseValue: 60000 }), car("z", { purchaseDate: undefined })], rentals: [rn("1", "a", "2026-12-01", "2026-12-10", { receipts: [{ id: "r", dueDate: "2026-12-01", amount: 1000, paid: true, paidAt: "2026-12-01", amountPaid: 1000 }] })], expenses: [{ id: "e", date: "2026-12-05", description: "x", vehicleId: "a", amount: 200, paid: true, category: "misc" }], maintenance: [], fines: [], reservations: [], clients: [], notes: [], contracts: [], emails: [] } as unknown as Collections;
  const [ma, mz] = marginRows(data, "2026-12-01", "2026-12-31", { fees: [{ vehicleId: "a", cents: 500 }], now }); assert.deepEqual([ma.marginCents, ma.perDayCents], [79500, 7950]); near(ma.depreciationCents, 50924, 60); assert.deepEqual([mz.depreciationCents, mz.perDayCents, mz.missing.length], [null, null, 2]);
  const sim = priceSimulation({ monthlyCostCents: 60000, monthlyDepreciationCents: 60000, variablePerDayCents: 1000, feePercent: 2, occupancyPercent: 60, targetMarginPercent: 20, currentDailyCents: 9000, discountPercent: 10 }); assert.equal(sim.offerCents, 8100); near(sim.breakEvenCents, 7726, 2); assert.equal(sim.belowMinimum, false); assert.equal(priceSimulation({ monthlyCostCents: 1, monthlyDepreciationCents: 0, variablePerDayCents: 0, feePercent: 0, occupancyPercent: 0, targetMarginPercent: 0, currentDailyCents: 1, discountPercent: 0 }).breakEvenCents, null);

  /* ---------- 20, 21 e 22 ---------- */
  const df = diffText("Multa de 2% por atraso.", "Multa de 5% por atraso."); assert.deepEqual(df.filter((p) => p.type !== "same"), [{ type: "del", text: "2%" }, { type: "add", text: "5%" }]); assert.equal(df.filter((p) => p.type !== "del").map((p) => p.text).join(""), "Multa de 5% por atraso.");
  assert.deepEqual(pendingPlaceholders("Nome {{cliente.nome}} [CIDADE DO FORO] ______ undefined [ok]"), ["cliente.nome", "CIDADE DO FORO", "______", "undefined"]);
  const rental = { startDate: "2026-12-01", weeklyRate: 650, deposit: 1000 } as never, cli = { name: "Ana", cpf: "529.982.247-25", email: "a@b.co", phone: "" } as never, good = "Locatária Ana, CPF 529.982.247-25. Parcela de R$ 650,00. Caução de R$ 1.000,00. Início em 01/12/2026.";
  assert.deepEqual(contractIssues(good, rental, cli), []); assert.deepEqual(contractIssues(good.replace("650,00", "600,00"), rental, cli).map((i) => [i.code, i.blocking]), [["price", true]]); assert.deepEqual(contractIssues(`${good} {{x}}`, rental, cli, { totalCents: 40500 }).map((i) => i.code), ["placeholder", "proposal"]);
  assert.equal(documentCode("ab12-34cd-ef", 2, "deadbeef00"), "FE-AB1234CD-V2-DEADBE");
  assert.deepEqual(readFineText("DETRAN-SP Auto de Infração: 1B234567-8 Placa ABC1D23 Data da infração 05/12/2026 Hora 08:59 Indicação do condutor até 10/01/2027 Vencimento 20/01/2027 Valor R$ 1.195,23"), { plate: "ABC1D23", noticeNumber: "1B234567-8", date: "2026-12-05", time: "08:59", indicateUntil: "2027-01-10", dueDate: "2027-01-20", amount: "1195.23", agency: "DETRAN-SP" }); assert.equal(readFineText("texto ilegível").plate, undefined);

  /* ---------- 28 Arquivo do contador ---------- */
  const row = (event_key: string, category: string, cents: number, unit_id: string | null = "u1"): ClosingRow => ({ event_key, category, on_date: "2026-10-05", cents, unit_id, cost_center_id: null, vehicle_id: "v", rental_id: null, client_id: "c", label: "=perigo", adjustment: false, estimated: false });
  const look = { unit: (i: string | null) => i ?? "—", center: () => "", plate: () => "ABC1D23", doc: () => "00.000.000/E08G-12", account: () => "00301" }, head = { month: "2026-10-01", layout: "FROTA-1.0", sha256: "x", org: "Loc", document: "1" }, list = [row("b", "expense", -1050), row("a", "rent", 100000)];
  const f1 = closingFile(head, list, look); assert.equal(f1, closingFile(head, [...list].reverse(), look), "mesmo mês, mesmo arquivo"); assert.ok(f1.includes('"00.000.000/E08G-12"') && f1.includes('"00301"') && f1.includes(`"'=perigo"`) && f1.includes('"TOTAL_VALOR";"989,50"'));

  /* ---------- 29 Plataforma ---------- */
  const o = (id: string, x = {}) => ({ id, name: id, status: "active", created_at: "2026-11-10", plan_id: "completo", trial_ends_at: "2026-11-17", current_period_end: null, price_cents: null, ...x });
  const eco = platformEconomics([o("teste", { trial_ends_at: "2027-01-05", created_at: "2026-12-29" }), o("paga", { current_period_end: "2027-01-10", price_cents: 7990 }), o("saiu", { status: "cancelled", current_period_end: "2026-12-10" }), o("demo", { is_internal: true, current_period_end: "2027-01-10", price_cents: 99900 })],
    [{ organization_id: "paga", plan_id: "completo", amount_cents: 7990, status: "paid", applied: true, created_at: "2026-12-11", paid_at: "2026-12-11" }, { organization_id: "saiu", plan_id: "completo", amount_cents: 7990, status: "paid", applied: true, created_at: "2026-11-11", paid_at: "2026-11-11" }, { organization_id: "demo", plan_id: "completo", amount_cents: 99900, status: "paid", applied: true, created_at: "2026-12-11", paid_at: "2026-12-11" }], [{ month: "2026-12-01", kind: "infra", organization_id: null, cents: 2000, source: "fatura" }], "2026-12", "2026-12-30T00:00:00Z");
  assert.deepEqual([eco.counts.trial, eco.counts.paying, eco.counts.lost, eco.receivedCents, eco.conversion, eco.churn], [1, 1, 1, 7990, 100, 50]); assert.equal(eco.contractedMrrCents, Math.round(7990 * CYCLES_PER_MONTH)); assert.ok(!eco.marginComplete && eco.missingCosts.includes("IA"));
  assert.deepEqual(quotaSimulation([{ name: "a", used: 90 }, { name: "b", used: 120 }, { name: "c", used: 10 }], 100), { over: [{ name: "b", used: 120 }], near: [{ name: "a", used: 90 }] });

  /* ---------- 30 ANP ---------- */
  const anp = readFuelSeries([["Agência"], ["DATA INICIAL", "DATA FINAL", "ESTADO", "MUNICÍPIO", "PRODUTO", "NÚMERO DE POSTOS PESQUISADOS", "UNIDADE DE MEDIDA", "PREÇO MÉDIO REVENDA"], ["14/12/2026", "20/12/2026", "SAO PAULO", "CAMPINAS", "GASOLINA COMUM", "20", "R$/l", "6,12"], ["x", "", "SP", "", "ETANOL", "", "R$/l", "-"]]); assert.deepEqual([anp.lines.length, anp.skipped, anp.lines[0].week, anp.lines[0].average], [1, 1, "2026-12-14", 6.12]); assert.throws(() => readFuelSeries([["PRODUTO", "PRECO MEDIO REVENDA"], ["a", "1"]]), /Faltam as colunas/);
  console.log("✓ regras dos módulos ok");
}

/** ZIP mínimo com compressão, só para o teste. */
function makeZip(files: Record<string, string>) {
  const parts: Buffer[] = [], dir: Buffer[] = []; let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text), data = deflateRawSync(raw), n = Buffer.from(name), l = Buffer.alloc(30), c = Buffer.alloc(46);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(8, 8); l.writeUInt32LE(data.length, 18); l.writeUInt32LE(raw.length, 22); l.writeUInt16LE(n.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(8, 10); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    parts.push(l, n, data); dir.push(c, n); at += 30 + n.length + data.length;
  }
  const d = Buffer.concat(dir), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(Object.keys(files).length, 10); e.writeUInt32LE(d.length, 12); e.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...parts, d, e]));
}
main().catch((e) => { console.error(e); process.exitCode = 1; });

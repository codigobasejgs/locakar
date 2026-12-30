/* eslint-disable @typescript-eslint/no-require-imports -- cenários dos recursos opcionais no navegador */
// Os 23 recursos opcionais, cada um operado pela própria tela: gravação, recarga, recusa, queda de internet e perfil sem permissão.
const fs = require("node:fs"), path = require("node:path"), { suite, day } = require("./lib.cjs"), { ui } = require("./ui.cjs"), { loadTs } = require("../sql/lab.cjs");
const PUBLIC = path.join(__dirname, "../../public/vehicles");

suite("modulos", {}, async (t) => {
  const { db, lab, tmp } = t, { MODULES } = await loadTs("lib/modules.ts"), o = await t.org("hub", MODULES.map((m) => m.key)), O = o.org;
  for (const [n, r] of [["operador", "operator"], ["financeiro", "finance"], ["leitor", "viewer"], ["gerente", "manager"], ["admin", "admin"]]) await lab.user(db, `${n}@hub.test`, O, r);
  await t.confirmAll(); await db.query("update organizations set name='Hub Rent', document='11222333000181', whatsapp='5519900001111' where id=$1", [O]); await t.settings(O, { pix: { key: "pix@hub.test", keyType: "email", name: "Hub", city: "Campinas", enabled: true } });
  const DOCS = ["529.982.247-25", "390.533.447-05", "111.444.777-35", "935.411.347-80", "168.995.350-09", "746.971.314-01", "987.654.321-00", "123.456.789-09"]; let nd = 0;
  const cpf = () => DOCS[nd++] ?? (() => { const n = String(100000000 + nd * 7919).split("").map(Number); for (const w of [10, 11]) { const s = n.reduce((a, x, i) => a + x * (w - i), 0) % 11; n.push(s < 2 ? 0 : 11 - s); } return n.join("").replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4"); })();
  const kit = {
    ...t, o, O, MODULES, U: ui(t), PHOTO: path.join(PUBLIC, "fiat-mobi.jpg"), PHOTO2: path.join(PUBLIC, "sem-foto.png"), COPY: { permissions: ["clipboard-read", "clipboard-write"] },
    at: (n, h = "09:00") => `${day(n)}T${h}`, br: (n) => day(n).split("-").reverse().join("/"), local: (url) => url.replace(/^https?:\/\/[^/]+/, t.BASE),
    staff: (who = "dono", opts = {}) => t.page({ email: `${who}@hub.test`, permissions: ["clipboard-read", "clipboard-write"], ...opts }), mobile: (x) => t.page({ width: 390, height: 844, permissions: ["clipboard-read", "clipboard-write"], ...x }),
    file: (n, x) => { const f = path.join(tmp, n); fs.writeFileSync(f, x); return f; },
    person: (id, name, extra = {}) => lab.client(db, O, id, "cpf", { cpf: cpf(), name, phone: "19988887777", email: `${id}@cli.test`, ...extra }), car: (id, name, extra) => lab.vehicle(db, O, id, { name, ...extra }),
    plate: async (id) => (await t.one("select plate p from vehicles where id=$1", [id])).p, rec: (id, due, amount, more = {}) => ({ id, dueDate: day(due), amount, paid: false, ...more }),
  };
  for (const part of ["venda", "operacao", "resultado", "juridico"]) await require(`./modulos/${part}.cjs`)(kit);
});

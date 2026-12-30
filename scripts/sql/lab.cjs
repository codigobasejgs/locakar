/* eslint-disable @typescript-eslint/no-require-imports -- laboratório local de testes SQL */
/**
 * Postgres REAL e descartável para o que o PGlite (uma conexão) não prova: concorrência, travas e upgrade.
 * Dependências ficam fora do projeto: npm i --prefix <pasta> embedded-postgres pg @electric-sql/pglite
 * Uso: NODE_PATH=<pasta>/node_modules node scripts/sql/<teste>.cjs
 */
const fs = require("fs"), os = require("os"), path = require("path"), net = require("net");
const { spawnSync } = require("child_process");
const { STUBS, M } = require("./saas-base.cjs");

// O Supabase concede tudo por padrão a anon/authenticated em objeto novo: o teste precisa da mesma condição para achar revoke faltando.
const DEFAULTS = ["tables", "functions", "sequences"].map((k) => `alter default privileges in schema public grant all on ${k} to anon, authenticated, service_role;`).join(" ");
const freePort = () => new Promise((ok) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); }); });

async function startLab() {
  let bin, pg;
  try {
    pg = require("pg");
    const root = path.dirname(require.resolve(`@embedded-postgres/${process.platform === "win32" ? "windows" : process.platform}-${process.arch}`));
    bin = [path.join(root, "..", "native", "bin"), path.join(root, "native", "bin")].find((d) => fs.existsSync(d));
    if (!bin) throw new Error();
  } catch { console.log("• Postgres real indisponível (instale embedded-postgres e pg fora do projeto): cenário NÃO EXECUTADO"); process.exitCode = 2; return null; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "frota-pg-"));
  const port = await freePort();
  // Sem pipe: o servidor herdaria a saída e o spawnSync nunca terminaria.
  const run = (cmd, args) => { const r = spawnSync(path.join(bin, cmd), args, { stdio: "ignore", windowsHide: true, timeout: 300_000 }); if (r.status !== 0) throw new Error(`${cmd} falhou (${r.status ?? r.error?.code}). ${fs.existsSync(path.join(dir, "server.log")) ? fs.readFileSync(path.join(dir, "server.log"), "utf8").slice(-400) : ""}`); };
  run("initdb", ["-D", dir, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--locale=C", "--no-sync"]);
  // pg_ctl reduz privilégios no Windows: o servidor não aceita iniciar como administrador.
  run("pg_ctl", ["-D", dir, "-l", path.join(dir, "server.log"), "-w", "-o", `-p ${port} -h 127.0.0.1 -c fsync=off -c max_connections=60 -c timezone=UTC`, "start"]);
  const connect = async (database = "postgres") => { const c = new pg.Client({ host: "127.0.0.1", port, user: "postgres", database }); await c.connect(); c.on("error", () => {}); return c; };
  const clients = [];
  /** Cria usuário com papel numa locadora e a deixa ativa. */
  const user = async (db, email, org, role) => {
    const found = (await db.query("select id from auth.users where email=$1", [email])).rows[0];
    const id = found?.id ?? (await db.query("insert into auth.users(id,email) values (gen_random_uuid(),$1) returning id", [email])).rows[0].id;
    if (org) {
      await db.query("insert into memberships(user_id,organization_id,role) values ($1,$2,$3) on conflict do nothing", [id, org, role]);
      await db.query("insert into user_preferences(user_id,active_organization_id) values ($1,$2) on conflict (user_id) do update set active_organization_id=excluded.active_organization_id", [id, org]);
    }
    return id;
  };
  let plates = 0;
  /** Locadora ativa com proprietário. `on(...)` liga módulos. */
  const org = async (db, slug) => {
    const { id } = (await db.query("insert into organizations(slug,name,status) values ($1,$2,'active') returning id", [slug, `Loc ${slug}`])).rows[0];
    const owner = await user(db, `dono@${slug}.test`, id, "owner");
    return { org: id, owner, on: (...mods) => db.query("insert into org_modules(organization_id,module,enabled) select $1, m, true from unnest($2::text[]) m on conflict (organization_id,module) do update set enabled=true", [id, mods]) };
  };
  const vehicle = (db, o, id, extra = {}) => {
    const v = { id, organization_id: o, name: `Carro ${id}`, brand: "M", model: "X", year: 2024, image: "", category: "Hatch", transmission: "manual", fuel: "flex", seats: 5, plate: `TST${String(1000 + plates++)}`, ...extra }, k = Object.keys(v);
    return db.query(`insert into vehicles(${k}) values (${k.map((_, i) => `$${i + 1}`)})`, Object.values(v));
  };
  const client = (db, o, id, type = "cpf", extra = {}) => {
    const v = { id, organization_id: o, name: `Cliente ${id}`, phone: "11999990000", cpf: `${type}-${id}`, doc_type: type, ...extra }, k = Object.keys(v);
    return db.query(`insert into clients(${k}) values (${k.map((_, i) => `$${i + 1}`)})`, Object.values(v));
  };
  return {
    user, org, vehicle, client,
    port, connect,
    /** Banco novo com todas as migrations (ou até `upTo`, mais as de `also`). Devolve abridor de conexões. */
    async database(name, { upTo, from, also = [], defaults = true } = {}) {
      if (!from) { const root = await connect(); await root.query(`create database ${name}`); await root.end(); }
      const open = async () => { const c = await connect(name); clients.push(c); return c; };
      const db = await open();
      if (!from) await db.query(`do $$ begin create role anon; create role authenticated; create role service_role bypassrls; exception when duplicate_object then null; end $$;` + STUBS.replace(/create role[^\n]*\n/, "\n") + (defaults ? DEFAULTS : ""));
      for (const f of fs.readdirSync(M).filter((f) => f.endsWith(".sql")).sort().filter((f) => ((!upTo || f <= upTo) && (!from || f > from)) || also.includes(f))) {
        try { await db.query(fs.readFileSync(M + f, "utf8")); } catch (e) { e.message = `[${f}] ${e.message}`; throw e; }
      }
      return { db, open };
    },
    async stop() { for (const c of clients) await c.end().catch(() => {}); try { run("pg_ctl", ["-D", dir, "-m", "immediate", "-w", "stop"]); } catch { /* já parado */ } fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); },
  };
}

/** Executa como usuário autenticado (RLS ativa) numa conexão própria. */
async function asUser(c, userId, fn) {
  await c.query(`set role authenticated; select set_config('request.jwt.claim.sub', '${userId ?? ""}', false)`);
  try { return await fn(); } finally { await c.query(`reset role; select set_config('request.jwt.claim.sub', '', false)`); }
}
/** Mesma interface `rpc` do cliente Supabase, sobre uma conexão real. */
const rpcClient = (c) => ({
  async rpc(name, args = {}) {
    const keys = Object.keys(args), set = name === "claim_jobs";
    const value = (v) => (v && typeof v === "object" && !Array.isArray(v) ? JSON.stringify(v) : v);
    const call = `public.${name}(${keys.map((k, i) => `${k} => $${i + 1}`)})`;
    try {
      const { rows } = await c.query(set ? `select * from ${call}` : `select ${call} as x`, keys.map((k) => value(args[k])));
      return { data: set ? rows : (rows[0]?.x ?? null), error: null };
    } catch (e) { return { data: null, error: e }; }
  },
});

/** Importa TypeScript de src/ com os atalhos do projeto. */
const loadTs = (file) => {
  const { createJiti } = require("jiti");
  const src = path.resolve(__dirname, "../../src") + "/";
  return createJiti(__filename, { alias: { "server-only": path.resolve(__dirname, "../../node_modules/server-only/empty.js"), "@/": src } }).import(src + file);
};

module.exports = { startLab, asUser, rpcClient, loadTs };

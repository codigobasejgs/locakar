/* eslint-disable @typescript-eslint/no-require-imports -- ambiente local de testes ponta a ponta */
/**
 * Supabase local de teste: Postgres REAL e descartável com todas as migrações (RLS valendo) atrás das mesmas rotas HTTP
 * que o site usa (auth, rest, storage). Nada sai da máquina. Senha de todos os usuários: PASSWORD.
 */
const http = require("node:http"), crypto = require("node:crypto");
const { startLab } = require("../sql/lab.cjs");
const PASSWORD = "senha-de-teste-123", SERVICE = "chave-de-servico-local", ANON = "chave-publica-local";
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url"), id = (s) => `"${String(s).replace(/"/g, "")}"`;

/** `port: 0` escolhe uma porta livre; `db` recebe opções do laboratório (ex.: só algumas migrações). */
async function startSupabase({ port = 54361, name = "e2e", db: dbOpts } = {}) {
  const lab = await startLab();
  if (!lab) return null;
  const { db } = await lab.database(name, dbOpts), pg = require("pg"), pool = new pg.Pool({ host: "127.0.0.1", port: lab.port, user: "postgres", database: name, max: 20 });
  pool.on("error", () => {});
  const files = new Map(), log = [], tokens = new Map(), passwords = new Map(), mails = [], fail = { signup: false };
  const user = async (uid) => { const u = (await db.query("select * from auth.users where id=$1", [uid])).rows[0]; return u && { id: u.id, email: u.email, aud: "authenticated", role: "authenticated", email_confirmed_at: u.email_confirmed_at, app_metadata: {}, user_metadata: u.raw_user_meta_data ?? {}, created_at: "2026-01-01T00:00:00Z" }; };
  const session = async (uid) => { const exp = Math.floor(Date.now() / 1000) + 7200, u = await user(uid), access_token = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: uid, email: u.email, role: "authenticated", aud: "authenticated", exp, session_id: crypto.randomUUID() })}.bG9jYWwx`; tokens.set(access_token, uid); return { access_token, refresh_token: `r-${uid}`, token_type: "bearer", expires_in: 7200, expires_at: exp, user: u }; };
  // Assinatura do token é conferida pela lista de emitidos: token inventado não entra.
  const who = (q) => { const t = (q.headers.authorization ?? "").replace(/^Bearer\s+/i, "") || q.headers.apikey; return t === SERVICE ? { role: "service_role" } : tokens.has(t) ? { role: "authenticated", sub: tokens.get(t) } : { role: "anon" }; };
  const tx = async (w, fn) => { const c = await pool.connect(); try { await c.query("begin"); await c.query(`set local role ${w.role}`); await c.query("select set_config('request.jwt.claim.sub',$1,true)", [w.sub ?? ""]); const r = await fn(c); await c.query("commit"); return r; } catch (e) { await c.query("rollback").catch(() => {}); throw e; } finally { c.release(); } };

  /* ---------- PostgREST: só o que o projeto usa ---------- */
  const meta = new Map();
  const table = async (t) => { if (!meta.has(t)) { const cols = (await db.query("select column_name, udt_name from information_schema.columns where table_schema='public' and table_name=$1", [t])).rows; if (!cols.length) throw Object.assign(new Error(`relation ${t} não existe`), { code: "42P01" }); meta.set(t, Object.fromEntries(cols.map((c) => [c.column_name, c.udt_name]))); } return meta.get(t); };
  const split = (s) => { const out = []; let d = 0, q = false, cur = ""; for (const ch of s) { if (ch === '"') q = !q; if (!q && ch === "(") d++; if (!q && ch === ")") d--; if (ch === "," && !d && !q) { out.push(cur); cur = ""; } else cur += ch; } if (cur) out.push(cur); return out.map((x) => x.trim()).filter(Boolean); };
  const fk = async (a, b) => (await db.query("select a.attname col, f.attname ref from pg_constraint c join pg_attribute a on a.attrelid=c.conrelid and a.attnum=c.conkey[1] join pg_attribute f on f.attrelid=c.confrelid and f.attnum=c.confkey[1] where c.contype='f' and c.conrelid=$1::regclass and c.confrelid=$2::regclass limit 1", [`public.${a}`, `public.${b}`])).rows[0];
  async function columns(t, sel, alias = "t") {
    if (!sel || sel === "*") return `${alias}.*`;
    const out = [];
    for (const item of split(sel)) {
      const emb = item.match(/^(?:(\w+):)?(\w+)(?:!\w+)?\((.*)\)$/s);
      if (emb) {
        const [, as, rel, inner] = emb, up = await fk(t, rel), down = up ? null : await fk(rel, t), x = `e${out.length}`, cols = await columns(rel, inner, x);
        out.push(up ? `(select to_jsonb(_s) from (select ${cols} from public.${id(rel)} ${x} where ${x}.${id(up.ref)} = ${alias}.${id(up.col)}) _s) as ${id(as ?? rel)}` : `coalesce((select jsonb_agg(to_jsonb(_s)) from (select ${cols} from public.${id(rel)} ${x} where ${x}.${id(down.col)} = ${alias}.${id(down.ref)}) _s),'[]') as ${id(as ?? rel)}`);
      } else { const [a, b] = item.includes(":") ? item.split(":") : [null, item]; out.push(b === "*" ? `${alias}.*` : `${alias}.${id(b)}${a ? ` as ${id(a)}` : ""}`); }
    }
    return out.join(",");
  }
  const OPS = { eq: "=", neq: "<>", gt: ">", gte: ">=", lt: "<", lte: "<=", like: "like", ilike: "ilike" };
  /** or=(a.eq.1,and(b.eq.2,c.lt.3)) — grupos podem vir um dentro do outro. */
  const group = (k, v, types, args) => `(${split(v.slice(1, -1)).map((x) => { const g = x.match(/^(and|or)(\(.*\))$/), i = x.indexOf("."); return g ? group(g[1], g[2], types, args) : cond(x.slice(0, i), x.slice(i + 1), types, args); }).join(` ${k} `)})`;
  function cond(col, expr, types, args) {
    let not = false, m = expr;
    if (m.startsWith("not.")) { not = true; m = m.slice(4); }
    const op = m.slice(0, m.indexOf(".")), v = m.slice(m.indexOf(".") + 1), c = `t.${id(col)}`, type = types[col];
    if (!type) throw Object.assign(new Error(`column ${col} does not exist`), { code: "42703" });
    let sql;
    if (op === "is") sql = `${c} is ${{ null: "null", true: "true", false: "false" }[v]}`;
    else if (op === "in") { const list = split(v.slice(1, -1)).map((x) => x.replace(/^"|"$/g, "")); args.push(list); sql = `${c}::text = any($${args.length}::text[])`; }
    else { args.push(op.includes("like") ? v.replaceAll("*", "%") : v); sql = op.includes("like") ? `${c}::text ${OPS[op]} $${args.length}` : `${c} ${OPS[op]} $${args.length}::${type}`; }
    if (!sql) throw new Error(`operador ${op}`);
    return not ? `not (${sql})` : sql;
  }
  const RESERVED = new Set(["select", "order", "limit", "offset", "on_conflict", "columns"]);
  function where(u, types, args) {
    const parts = [];
    for (const [k, v] of u.searchParams) if (!RESERVED.has(k)) {
      if (k === "or" || k === "and") parts.push(group(k, v, types, args));
      else parts.push(cond(k, v, types, args));
    }
    return parts.length ? ` where ${parts.join(" and ")}` : "";
  }
  const single = (q, rows) => { if (!/pgrst\.object/.test(q.headers.accept ?? "")) return [200, rows]; return rows.length === 1 ? [200, rows[0]] : [406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned", details: `Results contain ${rows.length} rows` }]; };
  async function rest(q, u, body, w) {
    const t = decodeURIComponent(u.pathname.slice("/rest/v1/".length)), types = await table(t), args = [], prefer = q.headers.prefer ?? "", sel = u.searchParams.get("select");
    const cast = (row, k) => { args.push(row[k] !== null && typeof row[k] === "object" && !types[k].startsWith("_") ? JSON.stringify(row[k]) : row[k]); return `$${args.length}::${types[k]}`; };
    if (q.method === "GET" || q.method === "HEAD") {
      const cols = await columns(t, sel), wh = where(u, types, args), order = u.searchParams.get("order");
      const o = order ? ` order by ${order.split(",").map((x) => { const [c, ...f] = x.split("."); return `t.${id(c)} ${f.includes("desc") ? "desc" : "asc"}${f.includes("nullsfirst") ? " nulls first" : f.includes("nullslast") ? " nulls last" : ""}`; }).join(",")}` : "";
      const range = /^(\d+)-(\d+)$/.exec(q.headers.range ?? ""), lim = Math.min(Number(u.searchParams.get("limit") ?? (range ? range[2] - range[1] + 1 : 1000)), 1000), off = Number(u.searchParams.get("offset") ?? range?.[1] ?? 0);
      return tx(w, async (c) => {
        const count = /count=/.test(prefer) ? (await c.query(`select count(*)::int n from public.${id(t)} t${wh}`, args)).rows[0].n : null;
        const rows = q.method === "HEAD" ? [] : (await c.query(`select to_jsonb(_r) j from (select ${cols} from public.${id(t)} t${wh}${o} limit ${lim} offset ${off}) _r`, args)).rows.map((r) => r.j);
        return [...single(q, rows), { "content-range": `${rows.length ? `${off}-${off + rows.length - 1}` : "*"}/${count ?? "*"}` }];
      });
    }
    const back = /return=representation/.test(prefer);
    const ret = async (c, sql) => { const r = await c.query(back ? `with t as (${sql} returning *) select to_jsonb(_r) j from (select ${await columns(t, sel)} from t) _r` : sql, args); return back ? single(q, r.rows.map((x) => x.j)) : [q.method === "POST" ? 201 : 204]; };
    if (q.method === "POST") {
      const list = Array.isArray(body) ? body : [body], keys = [...new Set(list.flatMap((r) => Object.keys(r)))];
      if (!list.length) return [201, []];
      for (const k of keys) if (!types[k]) throw Object.assign(new Error(`Could not find the '${k}' column of '${t}' in the schema cache`), { code: "PGRST204" });
      const values = list.map((r) => `(${keys.map((k) => (k in r ? cast(r, k) : "default")).join(",")})`).join(",");
      let conf = "";
      if (/resolution=/.test(prefer)) { const on = u.searchParams.get("on_conflict") ?? (await db.query("select a.attname from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attnum=any(i.indkey) where i.indrelid=$1::regclass and i.indisprimary", [`public.${t}`])).rows.map((r) => r.attname).join(","); conf = ` on conflict (${on.split(",").map(id)}) do ${/ignore/.test(prefer) ? "nothing" : `update set ${keys.map((k) => `${id(k)}=excluded.${id(k)}`)}`}`; }
      return tx(w, (c) => ret(c, `insert into public.${id(t)} (${keys.map(id)}) values ${values}${conf}`));
    }
    if (q.method === "PATCH") { const set = Object.keys(body).map((k) => { if (!types[k]) throw Object.assign(new Error(`coluna ${k}`), { code: "PGRST204" }); return `${id(k)}=${cast(body, k)}`; }), wh = where(u, types, args); return tx(w, (c) => ret(c, `update public.${id(t)} t set ${set}${wh}`)); }
    if (q.method === "DELETE") { const wh = where(u, types, args); return tx(w, (c) => ret(c, `delete from public.${id(t)} t${wh}`)); }
    return [405, {}];
  }
  const fns = new Map();
  async function rpc(q, u, body, w) {
    const f = u.pathname.slice("/rest/v1/rpc/".length), given = q.method === "GET" ? Object.fromEntries(u.searchParams) : (body ?? {}), keys = Object.keys(given).filter((k) => k !== "select");
    if (!fns.has(f)) fns.set(f, (await db.query("select p.proretset, t.typname ret, t.typtype rt, coalesce(p.proargnames,'{}') names, array(select format_type(x,null) from unnest(p.proargtypes) with ordinality y(x,n) order by n) types from pg_proc p join pg_type t on t.oid=p.prorettype where p.pronamespace='public'::regnamespace and p.proname=$1", [f])).rows);
    const fn = fns.get(f).find((x) => keys.every((k) => x.names.includes(k)));
    if (!fn) return [404, { code: "PGRST202", message: `Could not find the function public.${f}(${keys})` }];
    const args = keys.map((k) => { const v = given[k], ty = fn.types[fn.names.indexOf(k)]; return ty.startsWith("json") ? (v == null ? null : JSON.stringify(v)) : v; });
    const call = `public.${id(f)}(${keys.map((k, i) => `${id(k)} => $${i + 1}::${fn.types[fn.names.indexOf(k)]}`)})`;
    return tx(w, async (c) => {
      if (fn.ret === "void") { await c.query(`select ${call}`, args); return [204]; }
      if (fn.proretset || fn.rt === "c") { const rows = (await c.query(`select to_jsonb(_r) j from ${call} _r`, args)).rows.map((r) => r.j); return fn.proretset ? single(q, rows) : [200, rows[0] ?? null]; }
      return [200, (await c.query(`select to_jsonb(${call}) j`, args)).rows[0]?.j ?? null];
    });
  }

  /* ---------- Storage: conteúdo em memória, permissão pelas políticas reais ---------- */
  async function storage(q, u, raw, w) {
    const p = decodeURIComponent(u.pathname.slice("/storage/v1/".length));
    const sees = (bucket, name) => tx(w, async (c) => Boolean((await c.query("select 1 from storage.objects where bucket_id=$1 and name=$2", [bucket, name])).rowCount));
    const list = p.match(/^object\/list\/([^/]+)$/);
    if (list) { const b = JSON.parse(raw.toString() || "{}"), pre = b.prefix ? `${b.prefix.replace(/\/$/, "")}/` : "", rows = await tx(w, async (c) => (await c.query("select name from storage.objects where bucket_id=$1 and name like $2", [list[1], `${pre}%`])).rows), names = [...new Set(rows.map((r) => r.name.slice(pre.length).split("/")[0]))]; return [200, names.map((n) => ({ name: n, id: files.has(`${list[1]}/${pre}${n}`) ? n : null }))]; }
    const signed = p.match(/^object\/sign\/([^/]+)(?:\/(.+))?$/);
    if (signed && q.method === "POST") {
      const b = JSON.parse(raw.toString() || "{}"), one = async (name) => ((await sees(signed[1], name)) && files.has(`${signed[1]}/${name}`) ? `/object/sign/${signed[1]}/${name}?token=${Buffer.from(name).toString("hex").slice(0, 24)}` : null);
      if (signed[2]) { const url = await one(signed[2]); return url ? [200, { signedURL: url }] : [400, { statusCode: "404", error: "not_found", message: "Object not found" }]; }
      return [200, await Promise.all(b.paths.map(async (x) => { const s = await one(x); return { path: x, signedURL: s, error: s ? null : "not found" }; }))];
    }
    const obj = p.match(/^object\/(?:(?:sign|public|authenticated)\/)?([^/]+)\/(.+)$/);
    if (obj && ["GET", "HEAD"].includes(q.method)) { const f = files.get(`${obj[1]}/${obj[2]}`), ok = f && (u.searchParams.has("token") || p.startsWith("object/public/") || (await sees(obj[1], obj[2]))); return ok ? [200, f.body, { "content-type": f.type }] : [400, { statusCode: "404", error: "not_found", message: "Object not found" }]; }
    if (obj && ["POST", "PUT"].includes(q.method)) {
      const has = (await db.query("select 1 from storage.objects where bucket_id=$1 and name=$2", [obj[1], obj[2]])).rowCount;
      if (has && q.method === "POST" && q.headers["x-upsert"] !== "true") return [400, { statusCode: "409", error: "Duplicate", message: "The resource already exists" }];
      const n = await tx(w, async (c) => (await c.query(has ? "update storage.objects set name=name where bucket_id=$1 and name=$2" : "insert into storage.objects(bucket_id,name) values ($1,$2)", [obj[1], obj[2]])).rowCount);
      if (!n) return [400, { statusCode: "403", error: "Unauthorized", message: "new row violates row-level security policy" }];
      let bodyBytes = raw, type = q.headers["content-type"] ?? "application/octet-stream";
      const bd = /boundary=(.+)$/.exec(type);
      if (bd) for (const part of raw.toString("latin1").split(`--${bd[1]}`)) { const i = part.indexOf("\r\n\r\n"); if (i > 0 && /filename=|name=""/.test(part.slice(0, i))) { type = /content-type: ([^\r\n]+)/i.exec(part.slice(0, i))?.[1] ?? type; bodyBytes = Buffer.from(part.slice(i + 4, -2), "latin1"); } }
      files.set(`${obj[1]}/${obj[2]}`, { body: bodyBytes, type });
      return [200, { Key: `${obj[1]}/${obj[2]}`, Id: obj[2], path: obj[2] }];
    }
    if (q.method === "DELETE") { const b = JSON.parse(raw.toString() || "{}"), bucket = p.split("/")[1], gone = await tx(w, async (c) => (await c.query("delete from storage.objects where bucket_id=$1 and name=any($2) returning name", [bucket, b.prefixes])).rows); gone.forEach((g) => files.delete(`${bucket}/${g.name}`)); return [200, gone]; }
    return [404, { message: "rota de arquivo" }];
  }

  async function auth(q, u, body, w) {
    const p = u.pathname.slice("/auth/v1/".length);
    if (p === "token") {
      if (u.searchParams.get("grant_type") === "refresh_token") return [200, await session(String(body.refresh_token).slice(2))];
      const row = (await db.query("select id, email_confirmed_at from auth.users where lower(email)=lower($1)", [body.email])).rows[0], right = row && body.password === (passwords.get(row.id) ?? PASSWORD);
      if (right && !row.email_confirmed_at) return [400, { error_code: "email_not_confirmed", msg: "Email not confirmed" }];
      return right ? [200, await session(row.id)] : [400, { error_code: "invalid_credentials", msg: "Invalid login credentials" }];
    }
    if (p === "signup") {
      if (fail.signup) return [429, { error_code: "over_email_send_rate_limit", msg: "email rate limit exceeded" }];
      // Conta já confirmada: o Supabase responde como se fosse nova, mas sem identidades e sem enviar e-mail.
      const old = (await db.query("select id, email_confirmed_at from auth.users where lower(email)=lower($1)", [body.email])).rows[0];
      if (old?.email_confirmed_at) return [200, { ...(await user(old.id)), id: crypto.randomUUID(), identities: [] }];
      if (old) { mails.push({ kind: "signup", to: body.email, redirect: u.searchParams.get("redirect_to") }); return [200, { ...(await user(old.id)), identities: [{ provider: "email" }] }]; }
      const row = (await db.query("insert into auth.users(email,raw_user_meta_data) values (lower($1),$2) returning id", [body.email, JSON.stringify(body.data ?? {})])).rows[0];
      passwords.set(row.id, body.password); mails.push({ kind: "signup", to: body.email, redirect: u.searchParams.get("redirect_to") });
      return [200, { ...(await user(row.id)), identities: [{ provider: "email" }] }]; // e-mail ainda não confirmado
    }
    if (p === "recover") { mails.push({ kind: "recovery", to: body.email, redirect: u.searchParams.get("redirect_to") }); return [200, {}]; }
    if (p === "user" && q.method === "PUT") { if (!w.sub) return [401, { msg: "invalid claim: missing sub claim" }]; if (body.password) { if (body.password === (passwords.get(w.sub) ?? PASSWORD)) return [422, { error_code: "same_password", msg: "New password should be different from the old password." }]; passwords.set(w.sub, body.password); } return [200, await user(w.sub)]; }
    if (p === "user") return w.sub ? [200, await user(w.sub)] : [401, { msg: "invalid claim: missing sub claim" }];
    if (p.startsWith("admin/users/") && q.method === "GET" && w.role === "service_role") { const x = await user(p.slice(12)); return x ? [200, x] : [404, { msg: "User not found" }]; }
    if (p === "logout") return [204];
    return [404, { msg: p }];
  }
  const server = http.createServer((q, s) => {
    const chunks = [];
    q.on("data", (c) => chunks.push(c)).on("end", async () => {
      const u = new URL(q.url, "http://x"), raw = Buffer.concat(chunks), cors = { "access-control-allow-origin": q.headers.origin ?? "*", "access-control-allow-headers": q.headers["access-control-request-headers"] ?? "*", "access-control-allow-methods": "*", "access-control-expose-headers": "content-range" };
      let r;
      try {
        if (q.method === "OPTIONS") r = [204];
        else {
          const w = who(q), json = () => (raw.length ? JSON.parse(raw.toString()) : null);
          r = u.pathname.startsWith("/rest/v1/rpc/") ? await rpc(q, u, json(), w) : u.pathname.startsWith("/rest/v1/") ? await rest(q, u, json(), w) : u.pathname.startsWith("/auth/v1/") ? await auth(q, u, json(), w) : u.pathname.startsWith("/storage/v1/") ? await storage(q, u, raw, w) : [404, {}];
        }
      } catch (e) { r = [e.code === "42501" ? 403 : e.code === "23505" ? 409 : 400, { code: e.code ?? "XX000", message: e.message, details: e.detail ?? null, hint: null }]; if (!/^(P0001|P0002|42501|23505|23P01|23514|22P02|23503)$/.test(e.code ?? "")) log.push(`${q.method} ${u.pathname}: ${e.message}`); }
      const [code, body, headers = {}] = r, bin = Buffer.isBuffer(body);
      s.writeHead(code, { "content-type": "application/json", ...cors, ...headers });
      s.end(body === undefined || code === 204 ? "" : bin ? body : JSON.stringify(body));
    });
  });
  try { await new Promise((ok, no) => server.once("error", no).listen(port, "127.0.0.1", ok)); } catch (e) { await pool.end(); await lab.stop(); throw e; }
  port = server.address().port;
  return { lab, db, port, mails, fail, passwords, url: `http://127.0.0.1:${port}`, files, log, session, confirm: (uid) => db.query("update auth.users set email_confirmed_at=now() where id=$1", [uid]),
    put: async (bucket, name, body, type = "application/pdf") => { await db.query("insert into storage.objects(bucket_id,name) values ($1,$2)", [bucket, name]); files.set(`${bucket}/${name}`, { body: Buffer.from(body), type }); },
    async stop() { server.closeAllConnections?.(); server.close(); await pool.end().catch(() => {}); await lab.stop(); } };
}
module.exports = { startSupabase, PASSWORD, SERVICE, ANON };

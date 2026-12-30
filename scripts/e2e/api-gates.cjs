/* eslint-disable @typescript-eslint/no-require-imports -- teste ponta a ponta com Node */
/**
 * Porta de TODAS as rotas de API (descobertas no código): sem sessão, sessão de locatário, papel só leitura e dono.
 * Uma rota nova entra sozinha. Rota pública precisa estar na lista abaixo, com o motivo.
 */
const assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path"), { startE2E } = require("./env.cjs"), { record } = require("./lib.cjs");
const PUBLIC = { "/api/public/org/[slug]": "marca da locadora", "/api/public/quote": "cotação pelo site (com limite)", "/api/public/change": "aditivo pelo código do link", "/api/sign": "assinatura pelo código do link", "/api/push/client": "aviso pelo código do contrato", "/api/fipe/query": "consulta autenticada no código", "/api/help": "eventos da ajuda" };
const READ_OK = { "/api/billing": "papel conferido depois, com mensagem própria", "/api/push": "avisos do próprio navegador", "/api/help/ask": "pergunta à ajuda", "/api/contracts/resolve": "prévia do contrato, não grava", "/api/platform/register": "criação da própria locadora", "/api/platform/invite": "aceite de convite pela própria pessoa", "/api/rentals/delete": "só o dono, com mensagem própria" };
const root = path.join(__dirname, "../../src/app/api"), walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? walk(path.join(d, x.name)) : x.name === "route.ts" ? [path.join(d, x.name)] : []));
const routes = walk(root).map((f) => ({ route: `/api/${path.relative(root, path.dirname(f)).replace(/\\/g, "/")}`, code: fs.readFileSync(f, "utf8") })).map((r) => ({ ...r, methods: ["GET", "POST", "PUT", "PATCH", "DELETE"].filter((m) => new RegExp(`export (?:const|async function|function) ${m}\\b`).test(r.code)) }));
(async () => {
  const e = await startE2E({ browser: false }); if (!e) return;
  try {
    const o = await e.lab.org(e.db, "porta"), viewer = await e.lab.user(e.db, "leitor@porta.test", o.org, "viewer"), ana = await e.lab.user(e.db, "ana@porta.test"); await e.db.query("update auth.users set email_confirmed_at=now()"); await e.lab.client(e.db, o.org, "ana", "cpf", { cpf: "529.982.247-25", email: "ana@porta.test" }); await e.db.query("update clients set user_id=$1 where id='ana'", [ana]);
    const cookie = async (uid) => { const s = await e.session(uid), v = `base64-${Buffer.from(JSON.stringify(s)).toString("base64url")}`, name = "sb-127-auth-token", parts = v.match(/.{1,3000}/gs); return parts.length === 1 ? `${name}=${v}` : parts.map((p, i) => `${name}.${i}=${p}`).join("; "); };
    const who = { visitante: {}, locatario: { authorization: `Bearer ${(await e.session(ana)).access_token}`, cookie: await cookie(ana) }, leitor: { cookie: await cookie(viewer) }, dono: { cookie: await cookie(o.owner) } }, table = [], bad = [];
    assert.equal((await fetch(`${e.BASE}/api/billing`, { headers: who.dono })).status, 200, "sessão do dono reconhecida");
    for (const r of routes) for (const m of r.methods) {
      const url = e.BASE + r.route.replace(/\[slug\]/, "porta").replace(/\[provider\]/, "mercadopago").replace(/\[kind\]/, "leitura").replace(/\[[^\]]+\]/g, "00000000-0000-4000-8000-000000000000"), row = { rota: r.route, metodo: m };
      for (const [n, headers] of Object.entries(who)) { if (n === "dono" && m !== "GET") continue; const x = await fetch(url, { method: m, headers: { "content-type": "application/json", ...headers }, body: m === "GET" ? undefined : "{}", redirect: "manual" }), t = await x.text(); row[n] = x.status; if (/at .*\.js:\d+|node_modules|service_role|chave-de-servico/.test(t)) bad.push(`${m} ${r.route} (${n}): expõe detalhe interno`); }
      table.push(row);
      if (!PUBLIC[r.route] && row.visitante < 400) bad.push(`${m} ${r.route}: aberta sem sessão (${row.visitante})`);
      if (!PUBLIC[r.route] && !/^\/api\/(tenant\/|webhooks)/.test(r.route) && row.locatario < 400) bad.push(`${m} ${r.route}: locatário entrou em rota da equipe (${row.locatario})`);
      if (m !== "GET" && !PUBLIC[r.route] && !/^\/api\/(tenant\/|webhooks)/.test(r.route) && row.leitor < 300) bad.push(`${m} ${r.route}: papel só leitura gravou (${row.leitor})`);
      // Quem só lê é barrado pelo PAPEL, antes de o corpo ser olhado: um 400 aqui esconderia uma rota aberta.
      if (m !== "GET" && !PUBLIC[r.route] && !READ_OK[r.route] && !/^\/api\/(tenant\/|webhooks|cron)/.test(r.route) && row.leitor !== 403) bad.push(`${m} ${r.route}: papel só leitura passou da porta (${row.leitor})`);
      if (Object.entries(row).some(([k, v]) => k !== "rota" && v === 500)) bad.push(`${m} ${r.route}: erro 500 ${JSON.stringify(row)}`);
    }
    if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify(table, null, 1));
    record("porta", table.map((r) => { const id = `${r.metodo} ${r.rota}`, wrong = bad.filter((x) => x.startsWith(`${id}:`) || x.startsWith(`${id} (`)); return { id: `porta/${id}`, titulo: `Porta de ${id}`, tipo: "porta", perfil: "visitante, locatário, somente leitura e dono", cobre: [`api:${id}`], itens: ["06"], estado: wrong.length ? "falhou" : "passou", observado: [Object.entries(r).filter(([k]) => !["rota", "metodo"].includes(k)).map(([k, v]) => `${k} ${v}`).join(", "), ...(PUBLIC[r.rota] ? [`pública: ${PUBLIC[r.rota]}`] : [])], ...(wrong.length ? { erro: wrong.join("; ") } : {}) }; }), e);
    assert.deepEqual(bad, []); assert.doesNotMatch(e.output(), /SAIDA-BLOQUEADA/);
    console.log(`✓ ${routes.length} rotas, ${table.length} métodos: visitante, locatário, leitor e dono`);
  } catch (x) { console.error(x); console.error(e.log.slice(0, 8), e.output().slice(-1500)); process.exitCode = 1; } finally { await e.stop(); }
})();

/* eslint-disable @typescript-eslint/no-require-imports -- carregado com node --require */
// Trava de saída do servidor de teste: nenhuma chamada para fora desta máquina. Tentativa vira erro e fica no log.
const net = require("node:net"), local = (h) => !h || /^(localhost|127\.|::1|0\.0\.0\.0|\[::1\])/.test(h);
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...a) {
  const o = Array.isArray(a[0]) ? a[0][0] : a[0], host = typeof o === "object" ? (o.path ? null : o.host) : typeof a[1] === "string" ? a[1] : null;
  if (!local(host)) { console.error(`[SAIDA-BLOQUEADA] ${host}`); const e = new Error(`saída bloqueada no teste: ${host}`); e.code = "ECONNREFUSED"; process.nextTick(() => this.destroy(e)); return this; }
  return connect.apply(this, a);
};
// Provedores simulados (opcional): a chamada vai para o simulador local em vez de ser recusada.
if (process.env.E2E_PROVIDERS) require("./providers.cjs").redirect(process.env.E2E_PROVIDERS);

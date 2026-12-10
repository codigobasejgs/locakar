/* eslint-disable @typescript-eslint/no-require-imports -- stub de teste: after() roda logo depois da resposta */
module.exports = { after: (fn) => { setTimeout(() => { Promise.resolve().then(fn).catch((e) => console.error("[after]", e)); }, 0); } };

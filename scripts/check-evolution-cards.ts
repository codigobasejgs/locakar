/** Evolution: botões/listas nativos com reserva numerada e teste restrito por telefone (dados fictícios, sem rede). */
import assert from "node:assert/strict";
import { parseMessage } from "../src/lib/copilot/parse";
import { cardOptions, evolutionInteractive, isHumanRequest, isTestPhone, normalizeTestPhones, numberedText, phoneVariants, withHumanOption } from "../src/lib/whatsapp/evolution-cards";

const menu = { text: "Olá! Como posso ajudar?", buttons: [{ id: "pay", title: "💰 Pagar" }, { id: "rental", title: "🚗 Minha locação" }, { id: "human", title: "🙋 Falar com atendente" }] };
const list = { text: "Escolha a parcela:", buttonText: "Ver parcelas", sections: [{ title: "Opções", rows: [{ id: "pay:r1|p1", title: "Semana 12 • ABC1D23", description: "R$ 700,00 · venc. 15/12/2026" }, { id: "pay:r1|p2", title: "Semana 13 • ABC1D23" }] }] };

// ---------- Reserva em texto numerado ----------
assert.equal(numberedText(menu), "Olá! Como posso ajudar?\n\n1. 💰 Pagar\n2. 🚗 Minha locação\n3. 🙋 Falar com atendente\n_Responda com o número._");
assert.equal(numberedText({ text: "Só texto" }), "Só texto");
assert.equal(numberedText({ text: "Menu\n1. A\n2. B", buttons: [{ id: "a", title: "A" }] }), "Menu\n1. A\n2. B", "não numera duas vezes");
assert.deepEqual(cardOptions(list).map((o) => o.id), ["pay:r1|p1", "pay:r1|p2"]);

// ---------- Corpo da Evolution ----------
const b = evolutionInteractive(menu, "5511999990000")!;
assert.equal(b.path, "sendButtons");
assert.deepEqual((b.body.buttons as { type: string; id: string }[]).map((x) => [x.type, x.id]), [["reply", "pay"], ["reply", "rental"], ["reply", "human"]]);
assert.equal(b.body.number, "5511999990000");
const l = evolutionInteractive(list, "5511999990000")!;
assert.equal(l.path, "sendList");
const rows = (l.body.sections as { rows: { rowId: string; title: string; description?: string }[] }[])[0].rows;
assert.deepEqual(rows.map((r) => r.rowId), ["pay:r1|p1", "pay:r1|p2"], "rowId = id da ação (o toque volta para o mesmo fluxo)");
assert.ok(rows.every((r) => r.title.length <= 24 && (!r.description || r.description.length <= 72)), "limites do WhatsApp");
assert.equal(evolutionInteractive({ text: "oi" }, "5511999990000"), null, "só texto: envio normal");
assert.equal(evolutionInteractive({ text: "x", buttons: [1, 2, 3, 4].map((i) => ({ id: `b${i}`, title: `B${i}` })) }, "55"), null, "mais de 3 botões: não usa botão nativo");

// ---------- Toque no botão/lista chega como ação ----------
assert.deepEqual(parseMessage({ buttonsResponseMessage: { selectedButtonId: "human", selectedDisplayText: "🙋 Falar com atendente" } }), { kind: "action", id: "human" });
assert.deepEqual(parseMessage({ listResponseMessage: { singleSelectReply: { selectedRowId: "pay:r1|p2" } } }), { kind: "action", id: "pay:r1|p2" });
assert.deepEqual(parseMessage({ interactiveResponseMessage: { nativeFlowResponseMessage: { paramsJson: JSON.stringify({ id: "rental" }) } } }), { kind: "action", id: "rental" });
// Reserva: digitar o número da opção também vale.
assert.deepEqual(parseMessage({ conversation: "2" }, cardOptions(menu).map((o) => o.id)), { kind: "action", id: "rental" });

// ---------- Teste só para os números escolhidos ----------
assert.deepEqual(normalizeTestPhones(["(11) 99999-0000", "5511999990000", "abc", "", 7, "11 3333-4444"]), ["5511999990000", "551133334444"]);
assert.deepEqual(normalizeTestPhones("não é lista"), []);
assert.equal(normalizeTestPhones(Array.from({ length: 20 }, (_, i) => `1199999${String(i).padStart(4, "0")}`)).length, 10, "no máximo 10");
assert.deepEqual(phoneVariants("5511999990000").sort(), ["551199990000", "5511999990000"].sort(), "com e sem o 9º dígito");
assert.equal(isTestPhone("551199990000", ["5511999990000"]), true, "WhatsApp sem o 9: ainda é o número de teste");
assert.equal(isTestPhone("5511999990000", ["5511888880000"]), false);
assert.equal(isTestPhone(null, ["5511999990000"]), false);
assert.equal(isTestPhone("5511999990000", []), false, "lista vazia: ninguém no teste");

// ---------- Atendimento humano ----------
const withHuman = withHumanOption(list);
assert.equal(cardOptions(withHuman).at(-1)!.id, "human", "lista ganha 'Falar com atendente'");
assert.equal(withHumanOption(withHuman), withHuman, "não duplica");
assert.equal(withHumanOption(menu), menu, "botões (máx. 3) não mudam");
assert.equal(withHumanOption({ text: "só texto" }).text, "só texto");
const full = { text: "x", sections: [{ title: "Opções", rows: Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, title: `R${i}` })) }] };
assert.equal(withHumanOption(full), full, "lista cheia (10) não cresce");
assert.equal(isHumanRequest({ kind: "action", id: "human" }), true);
assert.equal(isHumanRequest({ kind: "text", text: "  Atendente " }), true);
assert.equal(isHumanRequest({ kind: "text", text: "falar com uma pessoa" }), true);
assert.equal(isHumanRequest({ kind: "text", text: "quero pagar" }), false);
assert.equal(isHumanRequest({ kind: "action", id: "c:pay" }), false);

console.log("✓ evolution cards: botões/lista nativos, reserva numerada, toque vira ação, teste só nos números escolhidos");

/** Evolution: sempre sendButtons (nunca lista), texto limpo, paginação "Mais opções" e ativação por conversa/telefone. */
import assert from "node:assert/strict";
import { parseMessage } from "../src/lib/copilot/parse";
import {
  cardOptions,
  evolutionInteractive,
  isEvolutionButtonsActive,
  isHumanRequest,
  isTestPhone,
  normalizeTestPhones,
  numberedText,
  pageOfButtons,
  parseMoreOffset,
  phoneVariants,
  stripNumberedTail,
  uniqueButtonTitles,
  withHumanOption,
} from "../src/lib/whatsapp/evolution-cards";

const menu = { text: "Olá! Como posso ajudar?", buttons: [{ id: "pay", title: "💰 Pagar" }, { id: "rental", title: "🚗 Minha locação" }, { id: "human", title: "🙋 Atendente" }] };
const shortList = {
  text: "Escolha a parcela:\n\n1. Semana 12 • ABC1D23 — R$ 700,00\n2. Semana 13 • ABC1D23 — R$ 700,00\n_Responda com o número ou toque na opção._",
  buttonText: "Ver parcelas",
  sections: [{ title: "Opções", rows: [{ id: "pay:r1|p1", title: "Semana 12 • ABC1D23", description: "R$ 700,00" }, { id: "pay:r1|p2", title: "Semana 13 • ABC1D23" }] }],
};
const clientMenu = {
  text: "Olá, JEFFERSON!\nAtendimento automático da *LOCAKAR*. Escolha uma opção:\n\n1. 💰 Pagar / 2ª via\n2. 🚗 Minha locação\n_Responda com o número ou toque na opção._",
  sections: [{
    title: "Opções",
    rows: [
      { id: "c:pay", title: "💰 Pagar / 2ª via" },
      { id: "c:rental", title: "🚗 Minha locação" },
      { id: "c:incident", title: "🛠️ Abrir ocorrência" },
      { id: "c:docs", title: "📄 Enviar documentos" },
      { id: "c:inspection", title: "📸 Vistoria" },
      { id: "c:reserve", title: "📅 Reserva" },
      { id: "c:contract", title: "✍️ Contrato" },
      { id: "app", title: "📱 App Oficial" },
    ],
  }],
};

// ---------- Limpeza da cauda numerada e reserva ----------
assert.equal(stripNumberedTail(shortList.text), "Escolha a parcela:");
assert.equal(numberedText(menu), "Olá! Como posso ajudar?\n\n1. 💰 Pagar\n2. 🚗 Minha locação\n3. 🙋 Atendente\n_Responda com o número._");

// ---------- Sempre sendButtons (mesmo quando o fluxo declarou sections/list) ----------
const bShort = evolutionInteractive(shortList, "5511999990000")!;
assert.equal(bShort.path, "sendButtons", "lista de 2 itens vira botões clicáveis diretos");
assert.equal(bShort.body.description, "Escolha a parcela:", "sem texto numerado duplicado no corpo do botão");
assert.deepEqual((bShort.body.buttons as { id: string }[]).map((x) => x.id), ["pay:r1|p1", "pay:r1|p2"]);

// ---------- Menu principal (8 + Atendente = 9 opções) paginado em 3 botões por tela ----------
const mainWithHuman = withHumanOption(clientMenu);
const allMain = cardOptions(mainWithHuman);
assert.equal(allMain.length, 9);
assert.equal(allMain.at(-1)!.id, "human");
assert.equal(withHumanOption(shortList), shortList, "submenu curto não ganha botão extra de atendente");

const p0 = evolutionInteractive(mainWithHuman, "5511999990000", 0)!;
assert.equal(p0.path, "sendButtons");
assert.deepEqual(p0.pageButtons.map((x) => x.id), ["c:pay", "c:rental", "evo_more:2"]);
assert.equal(parseMoreOffset({ kind: "action", id: "evo_more:2" }), 2);

const p1 = pageOfButtons(allMain, 2);
assert.deepEqual(p1.map((x) => x.id), ["c:incident", "c:docs", "evo_more:4"]);
const p2 = pageOfButtons(allMain, 4);
assert.deepEqual(p2.map((x) => x.id), ["c:inspection", "c:reserve", "evo_more:6"]);
const p3 = pageOfButtons(allMain, 6);
assert.deepEqual(p3.map((x) => x.id), ["c:contract", "app", "human"], "última página fecha com os 3 finais");

// 4 opções: página 2 tem 2 itens + botão de voltar ao início.
const four = [1, 2, 3, 4].map((i) => ({ id: `o${i}`, title: `Opção ${i}` }));
assert.deepEqual(pageOfButtons(four, 2).map((x) => x.id), ["o3", "o4", "evo_more:0"]);

// Títulos de botão sempre <=20 chars e únicos (exigência do buttonMessageV2).
const dup = uniqueButtonTitles([
  { id: "1", title: "Parcela semanal muito longa A" },
  { id: "2", title: "Parcela semanal muito longa B" },
]);
assert.equal(dup[0].displayText.length <= 20 && dup[1].displayText.length <= 20, true);
assert.notEqual(dup[0].displayText.toLowerCase(), dup[1].displayText.toLowerCase());

// ---------- Toque no botão nativo (native_flow ou quick_reply) vira ação ----------
assert.deepEqual(parseMessage({ interactiveResponseMessage: { nativeFlowResponseMessage: { paramsJson: JSON.stringify({ id: "evo_more:2" }) } } }), { kind: "action", id: "evo_more:2" });
assert.deepEqual(parseMessage({ buttonsResponseMessage: { selectedButtonId: "c:pay", selectedDisplayText: "💰 Pagar" } }), { kind: "action", id: "c:pay" });
assert.deepEqual(parseMessage({ conversation: "3" }, p0.pageButtons.map((o) => o.id)), { kind: "action", id: "evo_more:2" });

// ---------- Atendimento humano ----------
assert.equal(isHumanRequest({ kind: "action", id: "human" }), true);
assert.equal(isHumanRequest({ kind: "text", text: "  Atendente " }), true);
assert.equal(isHumanRequest({ kind: "text", text: "quero pagar" }), false);

// ---------- Controle de ativação ----------
assert.deepEqual(normalizeTestPhones(["(11) 99999-0000", "5511999990000"]), ["5511999990000"]);
assert.deepEqual(phoneVariants("5511999990000").sort(), ["551199990000", "5511999990000"].sort());
assert.equal(isTestPhone("551199990000", ["5511999990000"]), true);
assert.equal(isEvolutionButtonsActive(false, [], "5511999990000"), false, "chave desligada: reversão total");
assert.equal(isEvolutionButtonsActive(true, [], "5511999990000"), true, "lista vazia: vale para qualquer conversa em modo Botões");
assert.equal(isEvolutionButtonsActive(true, ["5511999990000"], "5511888880000"), false, "lista preenchida: restringe ao número");

console.log("✓ evolution cards: sempre sendButtons (sem lista), texto limpo, paginação 'Mais opções', títulos únicos <=20 e ativação/reversão");

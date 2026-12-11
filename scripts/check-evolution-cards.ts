/** Evolution: <=3 opções em sendButtons, 4..30 opções em sendCarousel (todos os botões visíveis, zero 'Mais opções', Atendente no 1º card). */
import assert from "node:assert/strict";
import { parseMessage } from "../src/lib/copilot/parse";
import { emailMatches, hashOtp, maskEmail, normalizeEmail, verifyOtp } from "../src/lib/customer-bot/otp";
import {
  cardOptions,
  evolutionInteractive,
  groupIntoCards,
  isEvolutionButtonsActive,
  isHumanRequest,
  isTestPhone,
  normalizeTestPhones,
  numberedText,
  phoneVariants,
  stripNumberedTail,
  uniqueButtonTitles,
  withHumanOption,
} from "../src/lib/whatsapp/evolution-cards";

const shortList = {
  text: "Escolha a parcela:\n\n1. Semana 12 • ABC1D23 — R$ 700,00\n2. Semana 13 • ABC1D23 — R$ 700,00\n_Responda com o número ou toque na opção._",
  buttonText: "Ver parcelas",
  sections: [{ title: "Opções", rows: [{ id: "pay:r1|p1", title: "Semana 12 • ABC1D23", description: "R$ 700,00" }, { id: "pay:r1|p2", title: "Semana 13 • ABC1D23", description: "R$ 700,00" }] }],
};

const fullClientMenu = {
  text: "Olá, JEFFERSON!\nCentral completa da *LOCAKAR*:",
  sections: [
    { title: "1/4 • Principal e Atendente", rows: [{ id: "c:pay", title: "💰 Pagar / 2ª via" }, { id: "c:rental", title: "🚗 Minha locação" }, { id: "human", title: "🙋 Falar com atendente" }] },
    { title: "2/4 • Recibos, Multas e Contrato", rows: [{ id: "c:history", title: "🧾 Recibos e histórico" }, { id: "c:fines", title: "⚠️ Minhas multas" }, { id: "c:contract", title: "✍️ Contrato" }] },
    { title: "3/4 • Veículo, Vistoria e Suporte", rows: [{ id: "c:vehicle", title: "🔧 Meu veículo" }, { id: "c:inspection", title: "📸 Fazer vistoria" }, { id: "c:incident", title: "🛠️ Ocorrências" }] },
    { title: "4/4 • Documentos, Reservas e Conta", rows: [{ id: "c:docs", title: "📄 Documentos" }, { id: "c:reserve", title: "📅 Reservas e locação" }, { id: "c:profile", title: "👤 Meu cadastro" }] },
  ],
};

// ---------- Limpeza da cauda numerada e reserva ----------
assert.equal(stripNumberedTail(shortList.text), "Escolha a parcela:");
assert.ok(numberedText(fullClientMenu).includes("12. 👤 Meu cadastro"), "reserva numerada inclui todos os 12 itens");

// ---------- <= 3 opções: 1 bloco sendButtons direto ----------
const bShort = evolutionInteractive(shortList, "5511999990000")!;
assert.equal(bShort.path, "sendButtons");
assert.equal(bShort.blocks.length, 1);
assert.equal(bShort.blocks[0].body.description, "Escolha a parcela:");
assert.deepEqual((bShort.blocks[0].body.buttons as { id: string }[]).map((x) => x.id), ["pay:r1|p1", "pay:r1|p2"]);

// ---------- > 3 opções: blocos sendButtons (100% compatíveis, sem sendCarousel e sem 'Mais opções') ----------
const cFull = evolutionInteractive(fullClientMenu, "5511999990000")!;
assert.equal(cFull.path, "sendButtons");
assert.equal(cFull.allOptions.length, 12);
assert.equal(cFull.blocks.length, 4, "4 blocos sendButtons de 3 botões cada");
assert.deepEqual((cFull.blocks[0].body.buttons as { id: string }[]).map((b) => b.id), ["c:pay", "c:rental", "human"], "Atendente já no 1º bloco, 1 toque sem navegar");
assert.equal(JSON.stringify(cFull.blocks).includes("Mais opções"), false, "nenhum botão 'Mais opções'");
assert.equal(cFull.blocks.every((b) => (b.body.buttons as unknown[]).length <= 3 && String(b.body.description).trim().length > 0), true);

// Lista plana >3 (ex.: 5 itens) também vira cards de até 3 botões, sem 'Mais opções'.
const five = { text: "Combustível:", sections: [{ title: "Tanque", rows: [1, 2, 3, 4, 5].map((i) => ({ id: `f${i}`, title: `Nível ${i}` })) }] };
const gFive = groupIntoCards(five);
assert.equal(gFive.length, 2);
assert.deepEqual(gFive.map((g) => g.rows.length), [3, 2]);

// withHumanOption mantém Atendente no 1º card se faltar.
const noHuman = { text: "Menu", sections: [{ title: "A", rows: [{ id: "c:pay", title: "Pagar" }, { id: "c:rental", title: "Locação" }, { id: "c:fines", title: "Multas" }] }, { title: "B", rows: [{ id: "c:docs", title: "Docs" }] }] };
const fixed = withHumanOption(noHuman);
assert.equal(fixed.sections[0].rows.some((r) => r.id === "human"), true, "Atendente entra no 1º card");
assert.equal(cardOptions(fixed).some((r) => r.id === "c:fines"), true, "item deslocado vai para o próximo card sem se perder");

// Títulos de botão sempre <=20 chars e únicos.
const dup = uniqueButtonTitles([
  { id: "1", title: "Parcela semanal muito longa A" },
  { id: "2", title: "Parcela semanal muito longa B" },
]);
assert.equal(dup[0].displayText.length <= 20 && dup[1].displayText.length <= 20, true);
assert.notEqual(dup[0].displayText.toLowerCase(), dup[1].displayText.toLowerCase());

// Toque em qualquer botão do carrossel vira ação.
assert.deepEqual(parseMessage({ interactiveResponseMessage: { nativeFlowResponseMessage: { paramsJson: JSON.stringify({ id: "c:fines" }) } } }), { kind: "action", id: "c:fines" });
assert.deepEqual(parseMessage({ conversation: "5" }, cFull.allOptions.map((o) => o.id)), { kind: "action", id: "c:fines" });

// ---------- OTP por e-mail (2FA) ----------
assert.equal(normalizeEmail("  JEFFERSON@Gmail.com "), "jefferson@gmail.com");
assert.equal(normalizeEmail("invalido"), "");
assert.equal(maskEmail("jefferson@gmail.com"), "je***@gmail.com");
assert.equal(emailMatches("  JEFFERSON@gmail.com ", "jefferson@gmail.com"), true);
assert.equal(emailMatches("outro@gmail.com", "jefferson@gmail.com"), false);
const h = hashOtp("654321", "client:c1");
assert.equal(verifyOtp("654321", h, "client:c1", Date.now() + 60_000), "ok");
assert.equal(verifyOtp("654321", h, "client:c2", Date.now() + 60_000), "wrong", "hash preso ao clientId: não vale para outro cliente");
assert.equal(verifyOtp("000000", h, "client:c1", Date.now() + 60_000), "wrong");
assert.equal(verifyOtp("654321", h, "client:c1", Date.now() - 1), "expired");
assert.equal(verifyOtp("12ab", h, "client:c1", Date.now() + 60_000), "invalid_format");

// ---------- Atendimento humano e ativação ----------
assert.equal(isHumanRequest({ kind: "action", id: "human" }), true);
assert.equal(isHumanRequest({ kind: "text", text: "  Atendente " }), true);
assert.deepEqual(normalizeTestPhones(["(11) 99999-0000", "5511999990000"]), ["5511999990000"]);
assert.deepEqual(phoneVariants("5511999990000").sort(), ["551199990000", "5511999990000"].sort());
assert.equal(isTestPhone("551199990000", ["5511999990000"]), true);
assert.equal(isEvolutionButtonsActive(false, [], "5511999990000"), false);
assert.equal(isEvolutionButtonsActive(true, [], "5511999990000"), true);

console.log("✓ evolution cards & OTP: carrossel completo sem 'Mais opções', Atendente no 1º card, 2FA por e-mail preso ao cliente");

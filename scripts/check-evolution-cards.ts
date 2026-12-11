/** Evolution: SEMPRE 1 única mensagem (<=3 em sendButtons, 4..10 em sendList V2, zero 'Mais opções', zero múltiplas mensagens). */
import assert from "node:assert/strict";
import { parseMessage } from "../src/lib/copilot/parse";
import { emailMatches, hashOtp, maskEmail, normalizeEmail, verifyOtp } from "../src/lib/customer-bot/otp";
import {
  cardOptions,
  evolutionInteractive,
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
  buttonText: "Abrir opções",
  sections: [
    { title: "Pagamentos e Locação", rows: [{ id: "c:pay", title: "💰 Pagar / 2ª via" }, { id: "c:history", title: "🧾 Recibos e histórico" }, { id: "c:rental", title: "🚗 Minha locação" }, { id: "c:contract", title: "✍️ Contrato" }] },
    { title: "Veículo e Suporte", rows: [{ id: "c:fines", title: "⚠️ Minhas multas" }, { id: "c:vehicle", title: "🔧 Veículo e vistoria" }, { id: "c:incident", title: "🛠️ Ocorrências" }] },
    { title: "Documentos e Atendimento", rows: [{ id: "c:docs", title: "📄 Documentos" }, { id: "c:reserve", title: "📅 Reservas e locação" }, { id: "human", title: "🙋 Falar com atendente" }] },
  ],
};

// ---------- Limpeza da cauda numerada e reserva ----------
assert.equal(stripNumberedTail(shortList.text), "Escolha a parcela:");
assert.ok(numberedText(fullClientMenu).includes("10. 🙋 Falar com atendente"), "reserva numerada inclui os 10 itens");

// ---------- <= 3 opções: 1 única mensagem sendButtons ----------
const bShort = evolutionInteractive(shortList, "5511999990000")!;
assert.equal(bShort.path, "sendButtons");
assert.equal(bShort.body.description, "Escolha a parcela:");
assert.deepEqual((bShort.body.buttons as { id: string }[]).map((x) => x.id), ["pay:r1|p1", "pay:r1|p2"]);

// ---------- 4..10 opções: 1 ÚNICA mensagem sendList V2 com TODAS as opções juntas ----------
const cFull = evolutionInteractive(fullClientMenu, "5511999990000")!;
assert.equal(cFull.path, "sendList");
assert.equal(cFull.allOptions.length, 10);
const sections = cFull.body.sections as { title: string; rows: { rowId: string; title: string }[] }[];
assert.equal(sections.length, 3);
assert.equal(sections.every((s) => s.title.length <= 24 && s.rows.every((r) => r.title.length <= 24)), true, "respeita LIMITS.sectionTitle e rowTitle <= 24");
assert.equal(sections.flatMap((s) => s.rows).length, 10, "todas as 10 opções na mesma mensagem");
assert.equal(sections.flatMap((s) => s.rows).some((r) => r.rowId === "human"), true, "Atendente na mesma mensagem");
assert.equal(JSON.stringify(cFull.body).includes("Mais opções"), false);

// withHumanOption adiciona Atendente quando falta e há espaço (<10).
const nine = { text: "Menu", sections: [{ title: "Menu", rows: [{ id: "c:pay", title: "Pagar" }, { id: "c:rental", title: "Locação" }, { id: "c:fines", title: "Multas" }, { id: "c:docs", title: "Docs" }] }] };
assert.equal(cardOptions(withHumanOption(nine)).some((r) => r.id === "human"), true);

// Títulos de botão sempre <=20 chars e únicos.
const dup = uniqueButtonTitles([
  { id: "1", title: "Parcela semanal muito longa A" },
  { id: "2", title: "Parcela semanal muito longa B" },
]);
assert.equal(dup[0].displayText.length <= 20 && dup[1].displayText.length <= 20, true);
assert.notEqual(dup[0].displayText.toLowerCase(), dup[1].displayText.toLowerCase());

// Toque em opção da lista ou botão vira ação.
assert.deepEqual(parseMessage({ listResponseMessage: { singleSelectReply: { selectedRowId: "c:fines" } } }), { kind: "action", id: "c:fines" });
assert.deepEqual(parseMessage({ interactiveResponseMessage: { nativeFlowResponseMessage: { paramsJson: JSON.stringify({ id: "c:pay" }) } } }), { kind: "action", id: "c:pay" });
assert.deepEqual(parseMessage({ conversation: "5" }, cFull.allOptions.map((o) => o.id)), { kind: "action", id: "c:fines" });

// ---------- OTP por e-mail (2FA) ----------
assert.equal(normalizeEmail("  JEFFERSON@Gmail.com "), "jefferson@gmail.com");
assert.equal(maskEmail("jefferson@gmail.com"), "je***@gmail.com");
assert.equal(emailMatches("  JEFFERSON@gmail.com ", "jefferson@gmail.com"), true);
const h = hashOtp("654321", "client:c1");
assert.equal(verifyOtp("654321", h, "client:c1", Date.now() + 60_000), "ok");
assert.equal(verifyOtp("654321", h, "client:c2", Date.now() + 60_000), "wrong");

// ---------- Atendimento humano e ativação ----------
assert.equal(isHumanRequest({ kind: "action", id: "human" }), true);
assert.equal(isHumanRequest({ kind: "text", text: "  Atendente " }), true);
assert.deepEqual(normalizeTestPhones(["(11) 99999-0000", "5511999990000"]), ["5511999990000"]);
assert.deepEqual(phoneVariants("5511999990000").sort(), ["551199990000", "5511999990000"].sort());
assert.equal(isTestPhone("551199990000", ["5511999990000"]), true);
assert.equal(isEvolutionButtonsActive(false, [], "5511999990000"), false);
assert.equal(isEvolutionButtonsActive(true, [], "5511999990000"), true);

console.log("✓ evolution cards & OTP: SEMPRE 1 única mensagem (sendButtons <=3 / sendList V2 4..10) + 2FA por e-mail");

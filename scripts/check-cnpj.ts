/**
 * CNPJ alfanumérico e legado. Fontes (consultadas em 28/12/2026):
 *  - Serpro, "Cálculo dos dígitos verificadores de CNPJ alfanumérico": exemplo 12.ABC.345/01DE-35.
 *  - Receita Federal, primeiro CNPJ alfanumérico emitido: 00.000.000/E08G-12.
 */
import assert from "node:assert";
import { cnpjCheckDigits, docKind, hideDoc, isAlnumCNPJ, isValidCNPJ, isValidDoc, maskCNPJ, maskCpfCnpj, normalizeDoc } from "../src/lib/utils";
import { normalizePixKey, pixPayload } from "../src/lib/billing";
import { customerPayload } from "../src/lib/asaas";
import { pagBankCheckout, pagarmeLink } from "../src/lib/gateways";

// Oficiais e legados
assert.equal(cnpjCheckDigits("12ABC34501DE"), "35");
for (const ok of ["12.ABC.345/01DE-35", "12abc34501de35", "00.000.000/E08G-12", "11.222.333/0001-81", "00.000.000/0001-91"]) assert.ok(isValidCNPJ(ok), ok);
for (const bad of ["12.ABC.345/01DE-33", "12.ABC.345/01DE-34", "12.ABC.345/01DE-AB", "12.ABÇ.345/01DE-35", "11.222.333/0001-82", "00000000000000", "12ABC34501DE3", "", "12ABC34501DE355"]) assert.ok(!isValidCNPJ(bad), bad);

// Nunca vira CPF nem perde letras
assert.equal(docKind("12.ABC.345/01DE-35"), "cnpj");
assert.equal(docKind("529.982.247-25"), "cpf");
assert.equal(docKind("12ABC34501DE"), null);
assert.ok(!isValidDoc("529.982.247-25A", "cpf") && isValidDoc("529.982.247-25", "cpf"));
assert.notEqual(normalizeDoc("12.ABC.345/01DE-35"), normalizeDoc("12.345/01-35"));
assert.ok(isAlnumCNPJ("12ABC34501DE35") && !isAlnumCNPJ("11222333000181"));

// Máscara: digitação parcial, ida e volta
assert.equal(maskCNPJ("12abc34501de35"), "12.ABC.345/01DE-35");
assert.equal(maskCNPJ("12ABC34501DEXX35"), "12.ABC.345/01DE-35", "dígito verificador só aceita número");
assert.equal(maskCNPJ("12ab"), "12.AB");
assert.equal(maskCpfCnpj("52998224725"), "529.982.247-25");
assert.equal(maskCpfCnpj("12.ABC"), "12.ABC");
assert.equal(maskCpfCnpj("11222333000181"), "11.222.333/0001-81");
for (const d of ["12ABC34501DE35", "11222333000181"]) assert.equal(normalizeDoc(maskCNPJ(d)), d);
assert.equal(hideDoc("12.ABC.345/01DE-35", "cnpj"), "**.***.345/01DE-**");

// Pix estático: chave intacta dentro do código
assert.equal(normalizePixKey("12.abc.345/01de-35", "cnpj"), "12ABC34501DE35");
assert.equal(normalizePixKey("12.ABC.345/01DE-34", "cnpj"), null);
assert.ok(pixPayload({ key: "12.ABC.345/01DE-35", keyType: "cnpj", name: "X", city: "Y" }, 10).includes("12ABC34501DE35"));

// Provedores: Asaas recebe o documento original; quem não confirma suporte não recebe número truncado
const base = { txId: "3f1c2b4a-0000-4000-8000-000000000001", cents: 1000, title: "Teste", customer: { name: "Empresa", email: "a@example.com", phone: "11999990000", cpf: "12.ABC.345/01DE-35" }, returnUrl: "https://x.example/r", notifyUrl: "https://x.example/n", expiresAt: "2027-01-01T00:00:00-03:00" };
assert.equal(customerPayload({ id: "c1", name: "Empresa", cpf: "12.ABC.345/01DE-35" }, true).cpfCnpj, "12ABC34501DE35");
assert.throws(() => customerPayload({ id: "c1", name: "Empresa", cpf: "12ABC345" }, true), /CPF\/CNPJ/);
assert.ok(!JSON.stringify([pagBankCheckout(base), pagarmeLink(base)]).includes("12345"), "nenhum provedor recebe o CNPJ sem as letras");
assert.ok(JSON.stringify(pagarmeLink({ ...base, customer: { ...base.customer, cpf: "11.222.333/0001-81" } })).includes("11222333000181"));

console.log("✓ CNPJ alfanumérico e numérico ok");

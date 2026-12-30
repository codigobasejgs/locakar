import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/* ---------- Formatação ---------- */

const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const compactBrl = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
  notation: "compact",
  maximumFractionDigits: 1,
});

export const formatCurrency = (value?: number) => (value == null ? "—" : brl.format(value));
export const formatCompactCurrency = (value: number) => compactBrl.format(value);
export const formatNumber = (value?: number) => (value == null ? "—" : value.toLocaleString("pt-BR"));

export function formatDate(iso?: string) {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

/** Período da locação: sem data final, vale até o dono finalizar. */
export const formatPeriod = (start: string, end?: string) => (end ? `${formatDate(start)} a ${formatDate(end)}` : `desde ${formatDate(start)}, sem data final`);

/* ---------- Datas (ISO YYYY-MM-DD, fuso local) ---------- */

const pad = (n: number) => String(n).padStart(2, "0");

export const toISODate = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

export const todayISO = () => toISODate(new Date());

/** Data de hoje no fuso de São Paulo (o servidor da Vercel roda em UTC). */
export const todaySP = () => toISODate(new Date(new Date().toLocaleString("en-US", { timeZone: "America/Sao_Paulo" })));

export function parseISODate(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(iso: string, days: number) {
  const date = parseISODate(iso);
  date.setDate(date.getDate() + days);
  return toISODate(date);
}

export const daysBetween = (from: string, to: string) =>
  Math.round((parseISODate(to).getTime() - parseISODate(from).getTime()) / 86_400_000);

export const monthKey = (iso: string) => iso.slice(0, 7);

export function monthLabel(key: string) {
  const [y, m] = key.split("-").map(Number);
  const name = new Date(y, m - 1, 1).toLocaleDateString("pt-BR", { month: "short" }).replace(".", "");
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}/${String(y).slice(2)}`;
}

/** Últimos `count` meses (chaves YYYY-MM) terminando no mês de `ref`. */
export function lastMonths(count: number, ref = todayISO()) {
  const [y, m] = ref.split("-").map(Number);
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(y, m - 1 - (count - 1 - i), 1);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  });
}

/* ---------- Máscaras e validação ---------- */

export const onlyDigits = (value: string) => value.replace(/\D/g, "");

export function maskCPF(value: string) {
  return onlyDigits(value)
    .slice(0, 11)
    .replace(/(\d{3})(\d)/, "$1.$2")
    .replace(/(\d{3})(\d)/, "$1.$2")
    .replace(/(\d{3})(\d{1,2})$/, "$1-$2");
}

export function maskPhone(value: string) {
  const d = onlyDigits(value).slice(0, 11);
  if (d.length <= 2) return d ? `(${d}` : "";
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

/** Telefone brasileiro → número internacional sem símbolos (5519999999999). */
export function toWhatsAppNumber(phone?: string) {
  const d = onlyDigits(phone ?? "");
  if (d.length === 10 || d.length === 11) return `55${d}`;
  if ((d.length === 12 || d.length === 13) && d.startsWith("55")) return d;
  return null;
}

export const maskPlate = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 7);

/** Placa antiga (ABC1234) ou Mercosul (ABC1D23). */
export const isValidPlate = (plate: string) => /^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(plate);

/** Oculta o CPF para listagens: ***.456.789-** */
export function hideCPF(cpf: string) {
  const d = onlyDigits(cpf);
  return d.length === 11 ? `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**` : "—";
}

/** Calcula os dois dígitos verificadores de um CPF a partir dos 9 primeiros dígitos. */
export function cpfCheckDigits(base9: string) {
  const digit = (nums: string) => {
    const sum = [...nums].reduce((acc, n, i) => acc + Number(n) * (nums.length + 1 - i), 0);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  const first = digit(base9);
  return `${first}${digit(base9 + first)}`;
}

export function isValidCPF(value: string) {
  const d = onlyDigits(value);
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  return cpfCheckDigits(d.slice(0, 9)) === d.slice(9);
}

/**
 * CNPJ numérico ou alfanumérico (IN RFB 2.229/2024): 12 caracteres A-Z/0-9 + 2 dígitos verificadores.
 * Nunca use onlyDigits em CNPJ: tirar as letras cria outro documento.
 */
export const normalizeCNPJ = (value: string) => value.toUpperCase().replace(/[^0-9A-Z]/g, "");

const CNPJ_RE = /^[0-9A-Z]{12}\d{2}$/;

export function maskCNPJ(value: string) {
  const raw = normalizeCNPJ(value);
  // Os 2 últimos caracteres (dígitos verificadores) só aceitam números.
  const d = raw.slice(0, 12) + raw.slice(12).replace(/\D/g, "").slice(0, 2);
  return [d.slice(0, 2), d.slice(2, 5), d.slice(5, 8)].filter(Boolean).join(".") + (d.length > 8 ? `/${d.slice(8, 12)}` : "") + (d.length > 12 ? `-${d.slice(12)}` : "");
}

/** Dígitos verificadores pelo módulo 11 da Receita: valor do caractere = código ASCII − 48. */
export function cnpjCheckDigits(base12: string) {
  const digit = (base: string) => {
    const sum = [...base].reduceRight((acc, ch, i) => acc + (ch.charCodeAt(0) - 48) * (2 + ((base.length - 1 - i) % 8)), 0);
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  const first = digit(base12);
  return `${first}${digit(base12 + first)}`;
}

export function isValidCNPJ(value: string) {
  const d = normalizeCNPJ(value);
  if (!CNPJ_RE.test(d) || /^(\d)\1{13}$/.test(d)) return false;
  return cnpjCheckDigits(d.slice(0, 12)) === d.slice(12);
}

/** Forma única para comparar, buscar e guardar CPF ou CNPJ: sem pontuação e com letras maiúsculas. */
export const normalizeDoc = (value?: string | null) => normalizeCNPJ(value ?? "");

/** Tipo pelo formato (não confere os dígitos verificadores). null = incompleto ou desconhecido. */
export function docKind(value?: string | null): "cpf" | "cnpj" | null {
  const d = normalizeDoc(value);
  return /^\d{11}$/.test(d) ? "cpf" : CNPJ_RE.test(d) ? "cnpj" : null;
}

/** CNPJ com letras: nem todo provedor externo confirma suporte. */
export const isAlnumCNPJ = (value?: string | null) => docKind(value) === "cnpj" && /[A-Z]/.test(normalizeDoc(value));

/** Campo que aceita os dois documentos: vira CNPJ quando há letra ou mais de 11 caracteres. */
export function maskCpfCnpj(value: string) {
  const d = normalizeDoc(value);
  return d.length > 11 || /[A-Z]/.test(d) ? maskCNPJ(d) : maskCPF(d);
}

export const maskDoc = (v: string, type: "cpf" | "cnpj" = "cpf") => (type === "cnpj" ? maskCNPJ(v) : maskCPF(v));
/** CPF com letras é recusado (não vira outro número). */
export const isValidDoc = (v: string, type: "cpf" | "cnpj" = "cpf") => (type === "cnpj" ? isValidCNPJ(v) : /^\d+$/.test(normalizeDoc(v)) && isValidCPF(v));

export function hideDoc(doc: string, type: "cpf" | "cnpj" = "cpf") {
  if (type === "cnpj") {
    const d = normalizeCNPJ(doc);
    return CNPJ_RE.test(d) ? `**.***.${d.slice(5, 8)}/${d.slice(8, 12)}-**` : "—";
  }
  return hideCPF(doc);
}

export function maskCEP(value: string) {
  const d = onlyDigits(value).slice(0, 8);
  return d.length > 5 ? `${d.slice(0, 5)}-${d.slice(5)}` : d;
}

export const newId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/**
 * Autenticação de 2 fatores do WhatsApp (número do WhatsApp + e-mail cadastrado + token de 6 dígitos enviado por e-mail).
 * Puro e sem I/O: o token em texto puro nunca é persistido; apenas o hash SHA-256 vinculado ao escopo da sessão.
 */
import { createHash, randomInt, timingSafeEqual } from "node:crypto";

export const OTP_TTL_MS = 10 * 60_000; // 10 minutos
export const OTP_COOLDOWN_MS = 45_000; // evita spam de reenvio

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,180}\.[^\s@]{2,30}$/;

export function normalizeEmail(raw?: string | null): string {
  const clean = (raw ?? "").trim().toLowerCase();
  return clean.length <= 254 && EMAIL_RE.test(clean) ? clean : "";
}

/** Dica visual sem expor o endereço completo ("jefferson@gmail.com" → "je***@gmail.com"). */
export function maskEmail(raw?: string | null): string {
  const email = normalizeEmail(raw);
  if (!email) return "";
  const [user, domain] = email.split("@");
  const head = user.length <= 2 ? user.slice(0, 1) : user.slice(0, 2);
  return `${head}***@${domain}`;
}

const sha256 = (value: string) => createHash("sha256").update(value).digest();

/** Compara e-mail digitado com o do cadastro em tempo constante. */
export function emailMatches(typed?: string | null, stored?: string | null): boolean {
  const a = normalizeEmail(typed);
  const b = normalizeEmail(stored);
  if (!a || !b) return false;
  return timingSafeEqual(sha256(a), sha256(b));
}

/** Gera código criptográfico de 6 dígitos (100000..999999). */
export const generateOtp = (): string => String(randomInt(100_000, 1_000_000));

/** Hash SHA-256 preso ao escopo (`client:<id>` ou `manager:<org>:<phone>`), nunca reutilizável entre contas. */
export const hashOtp = (code: string, scope: string): string =>
  createHash("sha256").update(`${scope}:${code.trim()}`).digest("hex");

export type OtpCheck = "ok" | "wrong" | "expired" | "invalid_format";

/** Valida o código de 6 dígitos digitado contra o hash salvo e o prazo de expiração. */
export function verifyOtp(
  typed: string,
  expectedHash: string | null | undefined,
  scope: string,
  expiresAt: number | null | undefined,
  now = Date.now(),
): OtpCheck {
  const digits = typed.replace(/[\s-]/g, "");
  if (!/^\d{6}$/.test(digits)) return "invalid_format";
  if (!expectedHash || !/^[0-9a-f]{64}$/.test(expectedHash) || !expiresAt || now > expiresAt) return "expired";
  const actual = Buffer.from(hashOtp(digits, scope), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return timingSafeEqual(actual, expected) ? "ok" : "wrong";
}

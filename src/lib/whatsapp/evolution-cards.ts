/**
 * Card do autoatendimento → botões nativos da Evolution API v2 (puro; testado em scripts/check-evolution-cards.ts).
 * Sempre usa sendButtons (até 3 botões clicáveis na bolha, nunca gaveta de lista "Ver opções").
 * Quando um menu tem mais de 3 opções, pagina em blocos de botões com "➕ Mais opções" (evo_more:<offset>).
 * Se a Evolution recusar o envio interativo, envia uma única vez o menu completo em texto numerado.
 */
export interface CardOption {
  id: string;
  title: string;
  description?: string;
}

export interface CardLike {
  text: string;
  buttons?: CardOption[];
  sections?: { title: string; rows: CardOption[] }[];
  buttonText?: string;
}

export const MAX_REPLY_BUTTONS = 3;
export const MORE_PREFIX = "evo_more:";

/** Opções do card, na ordem em que aparecem (a mesma usada para "1", "2", ...). */
export const cardOptions = (c: CardLike): CardOption[] => c.sections?.flatMap((s) => s.rows) ?? c.buttons ?? [];

/** Remove a lista numerada anexada por `toCard`/`render` para que a bolha com botões fique limpa. */
export function stripNumberedTail(text: string): string {
  return text.replace(/\n\n1\. [\s\S]*?\n_Responda com o número[^_]*_$/u, "").trim();
}

/** Texto com todas as opções numeradas (reserva caso o envio de botões falhe, ou quando o teste está desligado). */
export function numberedText(c: CardLike): string {
  const opts = cardOptions(c);
  if (!opts.length || /\n1\. /.test(c.text)) return c.text;
  return `${c.text}\n\n${opts.map((o, i) => `${i + 1}. ${o.title}`).join("\n")}\n_Responda com o número._`;
}

const clip = (s: string, n: number) => {
  const clean = s.replace(/\s+/g, " ").trim();
  return clean.length > n ? `${clean.slice(0, n - 1).trimEnd()}…` : clean;
};

/**
 * Títulos de 1 a 20 caracteres sem repetição (a validação V2 da Evolution rejeita displayText vazio, >20 ou duplicado).
 */
export function uniqueButtonTitles(buttons: CardOption[]): { id: string; displayText: string }[] {
  const used = new Set<string>();
  return buttons.slice(0, MAX_REPLY_BUTTONS).map((b, idx) => {
    const base = clip(b.title || `Opção ${idx + 1}`, 20) || `Opção ${idx + 1}`;
    let candidate = base;
    let n = 2;
    while (used.has(candidate.toLowerCase())) {
      const suffix = ` ${n++}`;
      candidate = `${clip(base, 20 - suffix.length)}${suffix}`;
    }
    used.add(candidate.toLowerCase());
    return { id: b.id.slice(0, 256), displayText: candidate };
  });
}

/**
 * Fatia uma lista de opções em uma página de até 3 botões clicáveis.
 * - <= 3 opções: devolve todas em 1 tela, sem paginação.
 * - > 3 opções: mostra 2 opções + "➕ Mais opções" (`evo_more:<próximo>`), ou os 3 finais na última página.
 */
export function pageOfButtons(all: CardOption[], offset = 0): CardOption[] {
  if (all.length <= MAX_REPLY_BUTTONS) return all;
  const safeOffset = offset >= 0 && offset < all.length ? offset : 0;
  const rest = all.slice(safeOffset);
  if (rest.length <= MAX_REPLY_BUTTONS) {
    if (rest.length < MAX_REPLY_BUTTONS && safeOffset > 0 && !rest.some((o) => o.id === `${MORE_PREFIX}0`)) {
      return [...rest, { id: `${MORE_PREFIX}0`, title: "↩️ Início" }];
    }
    return rest;
  }
  return [rest[0], rest[1], { id: `${MORE_PREFIX}${safeOffset + 2}`, title: "➕ Mais opções" }];
}

/**
 * Corpo do POST `/message/sendButtons/<inst>` compatível com o motor INTERACTIVE_V2 da Evolution:
 * - sempre botões clicáveis (mesmo quando o fluxo original declarou `sections`/`list`);
 * - title vazio + description limpa (até 1024 chars), footer <= 60 chars, até 3 botões reply únicos.
 */
export function evolutionInteractive(c: CardLike, number: string, offset = 0): { path: "sendButtons"; body: Record<string, unknown>; pageButtons: CardOption[] } | null {
  const all = cardOptions(c);
  if (!all.length) return null;
  const pageButtons = pageOfButtons(all, offset);
  const clean = stripNumberedTail(c.text) || "Escolha uma opção:";
  const buttons = uniqueButtonTitles(pageButtons).map((b) => ({ type: "reply", displayText: b.displayText, id: b.id }));
  return {
    path: "sendButtons",
    pageButtons,
    body: {
      number,
      title: "",
      description: clip(clean, 1024),
      footer: "Toque em um botão abaixo.",
      buttons,
    },
  };
}

/** Extrai o offset de um clique em `evo_more:<offset>`, ou null se não for paginação. */
export function parseMoreOffset(ev: { kind: string; id?: string }): number | null {
  if (ev.kind !== "action" || !ev.id?.startsWith(MORE_PREFIX)) return null;
  const n = Number(ev.id.slice(MORE_PREFIX.length));
  return Number.isInteger(n) && n >= 0 && n < 100 ? n : null;
}

/* ---------- Atendimento humano ---------- */

export const HUMAN_ID = "human";
const HUMAN_OPT: CardOption = { id: HUMAN_ID, title: "🙋 Atendente", description: "Falar com a equipe" };

/** Toque em "Atendente" ou texto pedindo uma pessoa. */
export function isHumanRequest(ev: { kind: string; id?: string; text?: string }) {
  if (ev.kind === "action") return ev.id === HUMAN_ID;
  if (ev.kind === "text") return /^(atendente|humano|pessoa|suporte|falar com (um |uma )?(atendente|pessoa|humano))$/i.test((ev.text ?? "").trim());
  return false;
}

/**
 * Acrescenta "🙋 Atendente" apenas nos menus principais (`c:*` ou `v:*`), preservando submenus curtos
 * (como documentos, parcelas e formas de pagamento) em uma única tela de até 3 botões.
 */
export function withHumanOption<C extends CardLike>(c: C): C {
  const opts = cardOptions(c);
  const isMainMenu = opts.some((o) => o.id.startsWith("c:") || o.id.startsWith("v:"));
  if (!isMainMenu || opts.some((o) => o.id === HUMAN_ID) || opts.length >= 10) return c;
  if (c.sections?.length) {
    const sections = c.sections.map((s, i) => (i === c.sections!.length - 1 ? { ...s, rows: [...s.rows, HUMAN_OPT] } : s));
    return { ...c, sections };
  }
  return { ...c, buttons: [...(c.buttons ?? []), HUMAN_OPT] };
}

/* ---------- Controle de ativação por conversa / telefone ---------- */

/** Telefones de teste (dígitos) normalizados: "(11) 9 9999-0000" → "5511999990000". Vazios e inválidos saem. */
export function normalizeTestPhones(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out = new Set<string>();
  for (const raw of input) {
    if (typeof raw !== "string") continue;
    let d = raw.replace(/\D/g, "");
    if (d.length === 10 || d.length === 11) d = `55${d}`;
    if (/^\d{12,13}$/.test(d)) out.add(d);
    if (out.size >= 10) break;
  }
  return [...out];
}

/** Números equivalentes no Brasil (com e sem o 9º dígito do celular). */
export function phoneVariants(phone: string): string[] {
  const d = phone.replace(/\D/g, "");
  const m = /^55(\d{2})(9?)(\d{8})$/.exec(d);
  if (!m) return [d];
  return [...new Set([`55${m[1]}9${m[3]}`, `55${m[1]}${m[3]}`])];
}

/** A conversa está na lista restrita de telefones? */
export const isTestPhone = (phone: string | null | undefined, list: string[]) =>
  Boolean(phone) && phoneVariants(phone!).some((v) => list.some((t) => phoneVariants(t).includes(v)));

/**
 * Define se esta conversa usa botões nativos na Evolution:
 * - `enabled = false` → desligado geral (reversão imediata para texto numerado).
 * - `enabled = true` e `phones` vazio → vale para qualquer conversa que a equipe pôs em modo "Botões" na tela Conversas
 *   (as demais conversas da Evolution nascem e ficam em "Humano").
 * - `enabled = true` e `phones` preenchido → restringe apenas aos telefones listados.
 */
export function isEvolutionButtonsActive(enabled: boolean | undefined, phones: string[] | undefined, phone: string | null | undefined): boolean {
  if (!enabled) return false;
  if (!phones?.length) return true;
  return isTestPhone(phone, phones);
}

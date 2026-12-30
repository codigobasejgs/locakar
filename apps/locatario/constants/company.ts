/**
 * Contato da LOCAKAR, usado só no app dela. Outra locadora sem número: abre o WhatsApp para a pessoa escolher o contato.
 * Com o cliente logado, o app usa o número da locadora que vem do servidor (summary.support);
 * antes do login, o da marca pública da locadora do link (OrgProvider).
 */
export const SUPPORT_WHATSAPP = { e164: "5519989615873", display: "(19) 98961-5873" };

let orgWhatsapp: string | null = null;
let fallback = "";
/** Contato da locadora atual (definido pelo OrgProvider). */
export const setOrgWhatsapp = (digits: string | null, own = false) => {
  orgWhatsapp = digits;
  fallback = own ? SUPPORT_WHATSAPP.e164 : "";
};

const e164 = (v?: string | null) => {
  const d = (v ?? "").replace(/\D/g, "");
  if (!d) return null;
  return d.startsWith("55") ? d : `55${d}`;
};

export const whatsappUrl = (number?: string | null, text?: string) =>
  `https://wa.me/${e164(number) ?? e164(orgWhatsapp) ?? fallback}${text ? `?text=${encodeURIComponent(text)}` : ""}`;

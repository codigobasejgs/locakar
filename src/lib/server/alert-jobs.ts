import "server-only";
import { chargeKey, isPixReady, receiptsToCharge } from "@/lib/billing";
import { DEFAULT_SETTINGS } from "@/lib/constants";
import { receiptBalance } from "@/lib/finance";
import { GROUP_LABEL, REMIND_DAYS, buildNotices, dueForClient, type AlertGroup, type Notice } from "@/lib/notifications";
import { noticeToEvent } from "@/lib/push-events";
import { sendCharge } from "@/lib/server/charge";
import { emailLayout, sendEmail } from "@/lib/server/email";
import { PermanentError, UncertainError, enqueue, type JobHandler } from "@/lib/server/jobs";
import { brand, globalDb, loadOrg, runWithOrg, siteUrl } from "@/lib/server/org-context";
import { companyContacts, notifyStaff, sendPushToClient, serviceDb } from "@/lib/server/push";
import { isWhatsAppEnabled, sendWhatsApp } from "@/lib/server/whatsapp";
import { todaySP, toWhatsAppNumber } from "@/lib/utils";
import { fromRow } from "@/repositories/mapping";
import { mergeSettings, type Collections } from "@/repositories/types";
import type { Client, CompanySettings, FleetVehicle, Organization, Rental } from "@/types";

/**
 * Alertas diários por locadora em trabalhos pequenos e independentes:
 *   alerts.plan (lê os dados e decide) → alerts.client / alerts.digest / alerts.charge (um envio, um canal).
 */
const TABLES: Record<keyof Collections, string> = {
  vehicles: "vehicles", clients: "clients", rentals: "rentals", reservations: "reservations", expenses: "expenses",
  maintenance: "maintenance", fines: "fines", notes: "notes", contracts: "contracts", emails: "email_log",
};
const PAGE = 1000;

async function loadCollections(): Promise<Collections> {
  const db = serviceDb();
  const since = new Date(Date.now() - REMIND_DAYS * 86_400_000).toISOString();
  const entries = await Promise.all(
    (Object.keys(TABLES) as (keyof Collections)[]).map(async (key) => {
      const rows: Record<string, unknown>[] = [];
      // A API devolve no máximo 1.000 linhas por consulta: pagina até o fim.
      for (let from = 0; ; from += PAGE) {
        let q = db.from(TABLES[key]).select("*").order("id").range(from, from + PAGE - 1);
        if (key === "emails") q = q.gte("created_at", since);
        if (key === "contracts") q = q.eq("status", "pending");
        const { data, error } = await q;
        if (error) throw new Error(`${TABLES[key]}: ${error.message}`);
        rows.push(...(data ?? []));
        if ((data ?? []).length < PAGE) break;
      }
      return [key, rows.map((r) => fromRow(r))] as const;
    }),
  );
  return Object.fromEntries(entries) as unknown as Collections;
}

async function loadSettings(): Promise<CompanySettings> {
  const { data } = await serviceDb().from("settings").select("data").maybeSingle();
  return mergeSettings(DEFAULT_SETTINGS, data?.data as Partial<CompanySettings> | undefined);
}

const plan: JobHandler = async ({ job }) => {
  const org = job.organization_id!;
  const today = String(job.payload.day ?? todaySP());
  const queue = globalDb();
  const data = await loadCollections();
  const settings = await loadSettings();
  const notices = buildNotices(data, settings, today);
  const { email: adminEmail, phone: adminPhone } = companyContacts(settings);
  const add = (kind: string, key: string, payload: Record<string, unknown>) => enqueue(queue, org, kind, `${kind}:${key}:${today}`, { ...payload, day: today });

  // Clientes: um trabalho por canal, para um canal com problema não repetir o outro.
  const sent = new Set(data.emails.filter((e) => e.status === "sent" && e.kind === "alert_client").flatMap((e) => e.alertKeys ?? []));
  const byClient = new Map<string, Notice[]>();
  for (const n of dueForClient(notices, sent)) byClient.set(n.clientId!, [...(byClient.get(n.clientId!) ?? []), n]);
  for (const [clientId, list] of byClient) {
    const client = data.clients.find((c) => c.id === clientId);
    if (!client) continue;
    const payload = { clientId, keys: list.map((n) => n.key), urgent: list.some((n) => n.urgent), lines: list.map((n) => [GROUP_LABEL[n.group], n.clientText!]) };
    if (client.email) await add("alerts.client", `${clientId}:email`, { ...payload, channel: "email" });
    if (isWhatsAppEnabled() && toWhatsAppNumber(client.phone)) await add("alerts.client", `${clientId}:whatsapp`, { ...payload, channel: "whatsapp" });
    await add("alerts.client", `${clientId}:push`, { ...payload, channel: "push" });
  }

  // Resumo da empresa
  if (notices.length && settings.alerts.daily) {
    const payload = { notices: notices.map((n) => ({ group: n.group, urgent: n.urgent, text: n.adminText })) };
    if (adminEmail) await add("alerts.digest", "email", { ...payload, channel: "email", to: adminEmail });
    if (adminPhone && isWhatsAppEnabled()) await add("alerts.digest", "whatsapp", { ...payload, channel: "whatsapp", to: adminPhone });
  }

  // Cobranças com Pix
  const charged = new Set(data.emails.filter((e) => e.status === "sent" && e.kind === "charge").flatMap((e) => e.alertKeys ?? []));
  let charges = 0;
  if (isPixReady(settings.pix) && settings.pix.enabled !== false)
    for (const rental of data.rentals)
      for (const receipt of receiptsToCharge(rental, today))
        if (!charged.has(chargeKey(receipt.id, today)) && (await add("alerts.charge", receipt.id, { rentalId: rental.id, receiptId: receipt.id }))) charges++;

  await notifyStaff(notices.map(noticeToEvent), { db: serviceDb() }); // tem chave própria contra repetição
  return { notices: notices.length, clients: byClient.size, charges };
};

const clientAlert: JobHandler = async ({ job, effect }) => {
  const p = job.payload as { clientId: string; channel: string; keys: string[]; urgent: boolean; lines: [string, string][]; day: string };
  // Aviso de ontem não sai hoje: o planejamento do dia já cria um novo.
  if (p.day !== todaySP()) throw new PermanentError("Aviso vencido: não foi enviado no dia.");
  const db = serviceDb();
  const { data: row } = await db.from("clients").select("*").eq("id", p.clientId).maybeSingle();
  if (!row) throw new PermanentError("Cliente não encontrado.");
  const client = fromRow<Client>(row);
  const co = brand(), first = client.name.split(" ")[0];
  if (p.channel === "email") {
    if (!client.email) throw new PermanentError("Cliente sem e-mail.");
    const settings = await loadSettings();
    // Com chave de idempotência o provedor descarta a repetição: pode tentar de novo com segurança.
    await sendEmail(db, {
      kind: "alert_client", to: client.email, replyTo: settings.company.email || companyContacts(settings).email, alertKeys: p.keys, idempotencyKey: `job-${job.id}`,
      subject: p.urgent ? `Aviso importante sobre sua locação — ${co.name}` : `Lembrete da ${co.name}`,
      html: emailLayout({
        title: `Olá, ${first}!`, intro: `Temos um aviso sobre a sua locação com a ${co.name}:`,
        rows: p.lines.map(([group, text], i) => [`${i + 1}. ${group}`, text] as [string, string]),
        cta: co.whatsapp ? { label: `Falar com a ${co.name} no WhatsApp`, url: `https://wa.me/${co.whatsapp}` } : undefined,
        footerNote: "Se você já resolveu, desconsidere esta mensagem.",
      }),
    });
    return;
  }
  await effect();
  if (p.channel === "whatsapp") {
    const wa = await sendWhatsApp(db, {
      kind: "alert_client", phone: client.phone, alertKeys: p.keys,
      text: [`🔔 *Aviso da ${co.name}*`, "", `Olá, ${first}!`, ...p.lines.map(([, t]) => `• ${t}`), "", "Se já resolveu, desconsidere. Dúvidas? Responda esta mensagem."].join("\n"),
    });
    if (!wa.ok) throw wa.uncertain ? new UncertainError(wa.error) : new Error(wa.error);
    return;
  }
  const push = await sendPushToClient(client.id, {
    title: p.urgent ? `Aviso importante da ${co.name}` : `Lembrete da ${co.name}`, body: p.lines.map(([, t]) => t).join(" ").slice(0, 180), url: "/",
    severity: p.urgent ? "warning" : "info", tag: `lembrete-${client.id}`,
  }, "inicio");
  return { devices: push.sent };
};

const digest: JobHandler = async ({ job, effect }) => {
  const p = job.payload as { channel: string; to: string; day: string; notices: { group: AlertGroup; urgent: boolean; text: string }[] };
  if (p.day !== todaySP()) throw new PermanentError("Resumo vencido: não foi enviado no dia.");
  const db = serviceDb(), co = brand(), date = p.day.split("-").reverse().join("/");
  const groups = [...new Set(p.notices.map((n) => n.group))], urgent = p.notices.filter((n) => n.urgent).length;
  const of = (g: AlertGroup) => p.notices.filter((n) => n.group === g);
  if (p.channel === "email") {
    await sendEmail(db, {
      kind: "alert_digest", to: p.to, idempotencyKey: `job-${job.id}`, subject: `Resumo diário ${co.name} — ${urgent} urgente(s), ${p.notices.length} alerta(s)`,
      html: emailLayout({
        title: "Resumo diário de alertas", intro: `Alertas de ${date}.`,
        rows: groups.flatMap((g) => of(g).map((n, i, all) => [i === 0 ? `${GROUP_LABEL[g]} (${all.length})` : "", `${n.urgent ? "⚠ " : ""}${n.text}`] as [string, string])),
        cta: { label: "Abrir o painel", url: `${siteUrl()}/admin` },
      }),
    });
    return;
  }
  await effect();
  const wa = await sendWhatsApp(db, {
    kind: "alert_digest", phone: p.to,
    text: [`📋 *Resumo diário ${co.name}* — ${date}`, `${urgent} urgente(s) · ${p.notices.length} alerta(s)`, ...groups.flatMap((g) => ["", `*${GROUP_LABEL[g]}* (${of(g).length})`, ...of(g).slice(0, 8).map((n) => `${n.urgent ? "⚠️" : "•"} ${n.text}`)]), "", `Painel: ${siteUrl()}/admin`].join("\n"),
  });
  if (!wa.ok) throw wa.uncertain ? new UncertainError(wa.error) : new Error(wa.error);
};

const charge: JobHandler = async ({ job, effect }) => {
  const p = job.payload as { rentalId: string; receiptId: string; day: string };
  if (p.day !== todaySP()) throw new PermanentError("Lembrete vencido: não foi enviado no dia.");
  const db = serviceDb();
  const { data: row } = await db.from("rentals").select("*").eq("id", p.rentalId).maybeSingle();
  const rental = row ? fromRow<Rental>(row) : null;
  const receipt = rental?.receipts.find((r) => r.id === p.receiptId);
  // Confere de novo na hora de enviar: pode ter sido paga, cancelada ou contestada depois do planejamento.
  if (!rental || !receipt || rental.status === "cancelled" || receiptBalance(receipt) <= 0) return { skipped: "parcela resolvida" };
  const [{ data: c }, { data: v }, settings] = await Promise.all([
    db.from("clients").select("*").eq("id", rental.clientId).maybeSingle(),
    db.from("vehicles").select("*").eq("id", rental.vehicleId).maybeSingle(),
    loadSettings(),
  ]);
  if (!c) throw new PermanentError("Cliente não encontrado.");
  const { error } = await db.from("charge_reminders").insert({ receipt_id: receipt.id, day: p.day });
  if (error?.code === "23505" && job.attempts === 1) return { skipped: "já enviado hoje" };
  await effect();
  const out = await sendCharge(db, { rental, receipt, client: fromRow<Client>(c), vehicle: v ? fromRow<FleetVehicle>(v) : undefined, settings, today: p.day, replyTo: settings.company.email || companyContacts(settings).email, alertKeys: [chargeKey(receipt.id, p.day)] });
  return { channels: out.to.split(" e ").length };
};

export const ALERT_HANDLERS: Record<string, JobHandler> = { "alerts.plan": plan, "alerts.client": clientAlert, "alerts.digest": digest, "alerts.charge": charge };

/** Cria o planejamento do dia de cada locadora (repetir não duplica). */
export async function planDay(orgs: Pick<Organization, "id">[], day: string) {
  const db = globalDb();
  for (const o of orgs) await enqueue(db, o.id, "alerts.plan", `alerts.plan:${day}`, { day }, { max: 6 });
}

/** Contexto da locadora para cada trabalho, com cache por execução. */
export function orgRunner() {
  const cache = new Map<string, Promise<Organization | null>>();
  return async (job: { organization_id: string | null }, fn: () => Promise<void>) => {
    const id = job.organization_id;
    if (!id) return fn();
    if (!cache.has(id)) cache.set(id, loadOrg(id));
    const org = await cache.get(id)!;
    if (!org || !["active", "trial", "past_due"].includes(org.status)) throw new PermanentError("Locadora suspensa ou encerrada.");
    return runWithOrg({ org }, fn);
  };
}

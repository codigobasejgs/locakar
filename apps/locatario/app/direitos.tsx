import { useState } from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Empty, Screen, SectionTitle } from "../components/domain/Screen";
import { Badge, type BadgeTone } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { Input } from "../components/ui/Input";
import { date, money } from "../constants/format";
import { Radius, Spacing, type ThemeColors } from "../constants/theme";
import { useBrandName } from "../context/OrgProvider";
import { useApi } from "../hooks/useApi";
import { useLocatario } from "../hooks/useLocatario";
import { useThemedStyles } from "../hooks/useThemedStyles";
import { api } from "../services/api";
import { Scale } from "lucide-react-native";
import { useTheme } from "../context/ThemeProvider";

interface Entry { id: string; kind: string; cents: number; status: string; date: string; reason: string | null; contest: string | null; resolution: string | null }
interface Rights {
  enabled: { deposits: boolean; disputes: boolean; privacy: boolean };
  deposits: { rentalId: string; statement: { totals: { held?: number; balance?: number } & Record<string, number>; entries: Entry[] } }[];
  disputes: { id: string; target_type: string; target_id: string | null; cents: number; reason: string; status: string; resolution: string | null; created_at: string }[];
  requests: { protocol: string; kind: string; status: string; answer: string | null; created_at: string }[];
  possessions: { id: string; vehicle_name: string; plate: string; from_at: string; to_at: string | null }[];
}
type Target = { action: "contest_deposit"; id: string } | { action: "dispute"; type: "receipt"; rentalId: string; target: string } | { action: "privacy"; kind: string };
const KIND: Record<string, string> = { received: "Recebida", refund: "Devolvida a você", adjust: "Acerto", preauth: "Garantia no cartão", preauth_release: "Garantia liberada", withhold: "Retenção" };
const STATUS: Record<string, [string, BadgeTone]> = { proposed: ["Você pode contestar", "warning"], contested: ["Contestada, em análise", "info"], approved: ["Retenção confirmada", "neutral"], rejected: ["Retenção desfeita", "success"], done: ["Registrada", "neutral"] };
const DISPUTE: Record<string, [string, BadgeTone]> = { open: ["Em análise", "info"], accepted: ["Aceita", "success"], rejected: ["Não aceita", "danger"], withdrawn: ["Retirada", "neutral"], settled: ["Resolvida em acordo", "success"] };
const PRIVACY: [string, string][] = [["access", "Saber quais dados vocês têm"], ["correction", "Corrigir um dado"], ["deletion", "Pedir exclusão"], ["portability", "Receber meus dados"], ["objection", "Parar um uso"], ["information", "Tirar uma dúvida"]];
const ANSWER: Record<string, [string, BadgeTone]> = { received: ["Recebido", "warning"], identified: ["Recebido", "info"], in_review: ["Em revisão", "info"], answered: ["Respondido", "success"], denied: ["Negado, veja o motivo", "neutral"] };

/** Caução, contestações e dados pessoais. Só mostra o que a locadora oferece. */
export default function DireitosScreen() {
  const { colors } = useTheme(), brand = useBrandName(), styles = useThemedStyles(makeStyles), { activeRental } = useLocatario();
  const { data, error, loading, reload } = useApi<Rights>("/api/tenant/rights");
  const [target, setTarget] = useState<Target | null>(null), [text, setText] = useState(""), [busy, setBusy] = useState(false), [fail, setFail] = useState<string | null>(null), [ok, setOk] = useState<string | null>(null);
  const pick = (t: Target | null) => { setTarget(t); setText(""); setFail(null); setOk(null); };
  const send = async () => {
    setBusy(true); setFail(null);
    try { const r = await api<{ protocol?: string }>("/api/tenant/rights", { method: "POST", body: { ...target, text } }); pick(null); setOk(r.protocol ? `Pedido registrado. Protocolo ${r.protocol}.` : "Registrado. A locadora recebeu um aviso e vai responder por aqui."); await reload(); } catch (e) { setFail((e as Error).message); }
    setBusy(false);
  };
  const form = (question: string) => (
    <View style={{ gap: Spacing.sm }}>
      <Input label={question} value={text} onChangeText={setText} multiline maxLength={1000} accessibilityLabel={question} />
      {fail && <Text style={styles.error} accessibilityRole="alert">{fail}</Text>}
      <View style={styles.row}><Button label="Cancelar" size="sm" variant="ghost" disabled={busy} onPress={() => pick(null)} style={{ flex: 1 }} /><Button label="Enviar" size="sm" loading={busy} disabled={text.trim().length < 5} onPress={send} style={{ flex: 1 }} /></View>
    </View>
  );
  const e = data?.enabled, none = data && !e?.deposits && !e?.disputes && !e?.privacy && !data.possessions?.length;
  const open = (activeRental?.installments ?? []).filter((i) => !i.paid), disputed = new Set((data?.disputes ?? []).filter((d) => d.status === "open").map((d) => d.target_id));

  return (
    <Screen error={error} onRefresh={reload} loading={loading && !data}>
      {ok && <Card><Text style={styles.ok} accessibilityRole="alert">{ok}</Text></Card>}
      {(none || (data && !e)) && <Empty icon={<Scale color={colors.textMuted} size={36} />} title="Fale com a locadora" text={`A ${brand} trata caução, contestações e dados pessoais pelo atendimento.`} />}

      {e?.deposits && <><SectionTitle>Caução</SectionTitle>
        {data!.deposits.every((d) => !d.statement.entries.length) && <Text style={styles.muted}>Nenhum lançamento de caução.</Text>}
        {data!.deposits.flatMap((d) => d.statement.entries).map((x) => (
          <Card key={x.id} style={{ gap: Spacing.sm }}>
            <View style={styles.row}><Text style={[styles.title, { flex: 1 }]}>{KIND[x.kind] ?? x.kind} · {money(x.cents / 100)}</Text>{x.kind === "withhold" && <Badge label={STATUS[x.status]?.[0] ?? x.status} tone={STATUS[x.status]?.[1]} />}</View>
            <Text style={styles.muted}>{date(x.date)}{x.reason ? ` · ${x.reason}` : ""}</Text>
            {x.contest && <Text style={styles.body}>Sua contestação: {x.contest}</Text>}{x.resolution && <Text style={styles.body}>{brand}: {x.resolution}</Text>}
            {x.kind === "withhold" && x.status === "proposed" && (target?.action === "contest_deposit" && target.id === x.id ? form("Por que você não concorda?") : <Button label="Contestar retenção" size="sm" variant="outline" onPress={() => pick({ action: "contest_deposit", id: x.id })} />)}
          </Card>))}</>}

      {e?.disputes && <><SectionTitle>Contestações</SectionTitle>
        <Text style={styles.muted}>Enquanto a parcela estiver em análise, a {brand} não cobra esse valor. As outras parcelas continuam valendo.</Text>
        {data!.disputes.map((d) => <Card key={d.id} style={{ gap: 4 }}><View style={styles.row}><Text style={[styles.title, { flex: 1 }]}>{{ receipt: "Parcela", fine: "Multa", damage: "Avaria", deposit: "Caução" }[d.target_type] ?? "Outro"} · {money(d.cents / 100)}</Text><Badge label={DISPUTE[d.status]?.[0] ?? d.status} tone={DISPUTE[d.status]?.[1]} /></View><Text style={styles.body}>{d.reason}</Text>{d.resolution && <Text style={styles.body}>{brand}: {d.resolution}</Text>}</Card>)}
        {open.filter((i) => !disputed.has(i.id)).slice(0, 8).map((i) => <Card key={i.id} style={{ gap: Spacing.sm }}><Text style={styles.title}>{i.label || "Parcela"} · {money(i.amount)}</Text><Text style={styles.muted}>Vencimento {date(i.dueDate)}</Text>{target?.action === "dispute" && target.target === i.id ? form("O que está errado nesta parcela?") : <Button label="Contestar parcela" size="sm" variant="outline" onPress={() => pick({ action: "dispute", type: "receipt", rentalId: activeRental!.id, target: i.id })} />}</Card>)}</>}

      {Boolean(data?.possessions?.length) && <><SectionTitle>Carros que você dirigiu</SectionTitle>{data!.possessions.map((p) => <Card key={p.id} style={{ gap: 4 }}><Text style={styles.title}>{p.vehicle_name} · {p.plate}</Text><Text style={styles.muted}>{date(p.from_at)} a {p.to_at ? date(p.to_at) : "hoje"}</Text></Card>)}</>}

      {e?.privacy && <><SectionTitle>Seus dados pessoais</SectionTitle>
        {data!.requests.map((r) => <Card key={r.protocol} style={{ gap: 4 }}><View style={styles.row}><Text style={[styles.title, { flex: 1 }]}>{PRIVACY.find(([k]) => k === r.kind)?.[1] ?? "Pedido"}</Text><Badge label={ANSWER[r.status]?.[0] ?? r.status} tone={ANSWER[r.status]?.[1]} /></View><Text style={styles.muted}>Protocolo {r.protocol} · {date(r.created_at)}</Text>{r.answer && <Text style={styles.body}>{r.answer}</Text>}</Card>)}
        <Card style={{ gap: Spacing.sm }}><Text style={styles.title}>Fazer um pedido</Text>
          <View style={styles.choices} accessibilityRole="radiogroup">{PRIVACY.map(([kind, label]) => { const on = target?.action === "privacy" && target.kind === kind; return <TouchableOpacity key={kind} accessibilityRole="radio" aria-checked={on} onPress={() => pick({ action: "privacy", kind })} style={[styles.choice, on && styles.choiceOn]}><Text style={styles.body}>{label}</Text></TouchableOpacity>; })}</View>
          {target?.action === "privacy" && form("Conte o que você precisa")}
          <Text style={styles.muted}>Contrato, pagamentos e vistorias podem precisar ser guardados por obrigação legal. Nesse caso a resposta explica o motivo.</Text>
        </Card></>}
    </Screen>
  );
}

const makeStyles = (Colors: ThemeColors) =>
  StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: Spacing.sm },
  title: { color: Colors.text, fontSize: 15, fontWeight: "700" },
  body: { color: Colors.text, fontSize: 14, lineHeight: 20 },
  muted: { color: Colors.textMuted, fontSize: 13, lineHeight: 19 },
  ok: { color: Colors.success, fontSize: 14, fontWeight: "600", lineHeight: 20 },
  error: { color: Colors.danger, fontSize: 14, lineHeight: 20 },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: Spacing.sm },
  choice: { minHeight: 44, justifyContent: "center", paddingHorizontal: Spacing.md, borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.borderStrong },
  choiceOn: { borderColor: Colors.brandSoft, backgroundColor: Colors.brandTint },
});

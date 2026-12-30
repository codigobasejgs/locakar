import * as Clipboard from "expo-clipboard";
import { Camera, Check, Copy, CreditCard, Image as ImageIcon, X } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { AppState, Image, Linking, Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import QRCode from "react-native-qrcode-svg";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Empty } from "../../components/domain/Screen";
import { TenantPage } from "../../components/layout/TenantPage";
import { InstallmentBadge } from "../../components/domain/InstallmentStatus";
import { AsaasPay } from "../../components/domain/AsaasPay";
import { ErrorBanner } from "../../components/domain/ScreenState";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { date, money } from "../../constants/format";
import { Radius, Spacing, Type, type ThemeColors } from "../../constants/theme";
import { useTheme } from "../../context/ThemeProvider";
import { useThemedStyles } from "../../hooks/useThemedStyles";
import { useLayout } from "../../hooks/useLayout";
import { useLocatario } from "../../hooks/useLocatario";
import { api, type Installment } from "../../services/api";
import { pickProofImage, pickProofFile, sendPaymentProof } from "../../services/paymentProof";
import { useBrandName } from "../../context/OrgProvider";

type Step = "pix" | "proof" | "sent";
type Gateway = "mercadopago" | "pagbank" | "pagarme";
const GATEWAY_LABEL: Record<Gateway, string> = { mercadopago: "Mercado Pago", pagbank: "PagBank", pagarme: "Pagar.me" };

export default function PagamentosScreen() {
  const brandName = useBrandName();
  const { colors: Colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { summary, activeRental, error, refreshing, refresh } = useLocatario();
  const [open, setOpen] = useState<Installment | null>(null);
  const [step, setStep] = useState<Step>("pix");
  const [copied, setCopied] = useState(false);
  const [image, setImage] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  // Checkout aberto (InfinitePay ou gateway de link): id da tentativa. Ao voltar ao app, consulta o status e baixa sozinho.
  const [card, setCard] = useState<{ id: string; installmentId: string; gateway?: Gateway } | null>(null);
  const [cardBusy, setCardBusy] = useState(false);
  const [cardPaid, setCardPaid] = useState(false);
  const cardRef = useRef(card);
  cardRef.current = card;
  const cardEnabled = Boolean(summary?.infinitepay?.checkout);
  // Mercado Pago / PagBank / Pagar.me ativos (a LOCAKAR escolhe em Meios de pagamento).
  const gateways = (summary?.paymentMethods ?? []).filter((m): m is Gateway => m === "mercadopago" || m === "pagbank" || m === "pagarme");
  // Asaas: métodos habilitados pela LOCAKAR; parcela com cobrança Asaas aberta sempre mostra o pagamento online.
  const asaasMethods = summary?.asaas ? [...summary.asaas.methods, ...(summary.asaas.allowUndefined ? ["UNDEFINED"] : [])] : [];
  const asaasFor = (i: Installment) => Boolean(i.asaas) || asaasMethods.length > 0;
  // PIX QR Code (comprovante) só quando ativo; comprovante recusado sempre pode ser reenviado.
  const pixFor = (i: Installment) => Boolean(i.pixCode) || i.proofStatus === "rejected";
  const ipFor = (i: Installment) => cardEnabled || Boolean(i.infinitepay);
  const anyMethod = (i: Installment) => asaasFor(i) || ipFor(i) || pixFor(i) || gateways.length > 0;

  const installments = activeRental?.installments ?? [];
  const insets = useSafeAreaInsets();
  const { isDesktop, isTablet } = useLayout();
  const wide = isDesktop || isTablet;
  const openCount = installments.filter((i) => !i.paid).length;

  const openInstallment = (i: Installment) => {
    setOpen(i);
    if (i.infinitepay) setCard({ id: i.infinitepay.id, installmentId: i.id });
    setCardPaid(false);
    setStep("pix");
    setImage(null);
    setMessage(null);
    setCopied(false);
  };
  const close = () => !sending && !cardBusy && setOpen(null);

  const checkCard = async (silent = false) => {
    const current = cardRef.current;
    if (!current) return;
    if (!silent) setCardBusy(true);
    try {
      const r = await api<{ status: string }>(current.gateway ? "/api/tenant/gateways" : "/api/tenant/infinitepay", { method: "POST", body: { action: "check", id: current.id } });
      if (r.status === "paid") {
        setCardPaid(true);
        setCard(null);
        refresh();
      } else if (!silent) {
        setMessage(r.status === "amount_mismatch" ? `O valor pago é diferente do cobrado. Fale com a ${brandName}.` : `Ainda não recebemos a confirmação ${current.gateway ? `do ${GATEWAY_LABEL[current.gateway]}` : "da InfinitePay"}. Se você já pagou, aguarde alguns segundos e toque de novo.`);
      }
    } catch (e) {
      if (!silent) setMessage((e as Error).message);
    }
    if (!silent) setCardBusy(false);
  };

  // Voltou do checkout (app em primeiro plano): confere o pagamento automaticamente.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active" && cardRef.current) checkCard(true);
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const payWithCard = async () => {
    if (!open || !activeRental) return;
    setMessage(null);
    setCardBusy(true);
    try {
      const r = open.infinitepay ?? await api<{ id: string; url: string }>("/api/tenant/infinitepay", { method: "POST", body: { action: "checkout", rentalId: activeRental.id, installmentId: open.id } });
      setCard({ id: r.id, installmentId: open.id });
      await Linking.openURL(r.url);
    } catch (e) {
      setMessage((e as Error).message);
    }
    setCardBusy(false);
  };

  const payWithGateway = async (g: Gateway) => {
    if (!open || !activeRental) return;
    setMessage(null);
    setCardBusy(true);
    try {
      const r = await api<{ id: string; url: string }>("/api/tenant/gateways", { method: "POST", body: { action: "checkout", provider: g, rentalId: activeRental.id, installmentId: open.id } });
      setCard({ id: r.id, installmentId: open.id, gateway: g });
      await Linking.openURL(r.url);
    } catch (e) {
      setMessage((e as Error).message);
    }
    setCardBusy(false);
  };

  const copy = async () => {
    if (!open?.pixCode) return;
    await Clipboard.setStringAsync(open.pixCode);
    setCopied(true);
  };

  const pick = async (source: "camera" | "gallery") => {
    setMessage(null);
    try {
      const uri = await pickProofImage(source);
      if (uri) {
        setImage(uri);
        setStep("proof");
      }
    } catch (e) {
      setMessage((e as Error).message);
    }
  };

  const pickFile = async () => {
    setMessage(null);
    try { const uri = await pickProofFile(); if (uri) { setImage(uri); setStep("proof"); } }
    catch (e) { setMessage((e as Error).message); }
  };

  const send = async () => {
    if (!open || !image || !summary || !activeRental) return;
    setSending(true);
    setMessage(null);
    try {
      await sendPaymentProof({ clientId: summary.client.id, rentalId: activeRental.id, installmentId: open.id, imageUri: image });
      setStep("sent");
      refresh();
    } catch (e) {
      setMessage((e as Error).message);
    }
    setSending(false);
  };

  return (
    <>
    <TenantPage title="Pagamentos" subtitle={installments.length ? `${openCount} em aberto · ${installments.length - openCount} pago(s)` : undefined} refreshing={refreshing} onRefresh={refresh}>
        {error && <ErrorBanner message={error} onRetry={refresh} />}

        {installments.length === 0 ? (
          <Card>
            <Empty icon={<CreditCard color={Colors.textMuted} size={24} />} title="Nenhuma parcela" text="As parcelas da sua locação aparecem aqui." />
          </Card>
        ) : (
          <View style={styles.list}>
          {installments.map((i) => (
            <Card key={i.id} style={[{ gap: Spacing.s12, width: "100%" }, wide && styles.itemWide]}>
              <View style={styles.rowBetween}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.cardTitle}>{i.label || "Parcela"}</Text>
                  <Text style={styles.muted}>Vencimento {date(i.dueDate)}</Text>
                </View>
                <InstallmentBadge installment={i} />
              </View>
              <View style={styles.rowBetween}>
                <Text style={styles.muted}>{i.paid ? `Pago em ${date(i.paidAt)}` : i.late && i.total > i.amount ? `Parcela ${money(i.amount)} + multa e juros` : "Valor"}</Text>
                <Text style={[styles.amount, i.paid && { color: Colors.textMuted }, !i.paid && i.late && { color: Colors.danger }]}>{money(i.paid ? (i.amountPaid ?? i.amount) : i.total)}</Text>
              </View>
              {i.proofStatus === "rejected" && !i.paid && i.rejectionReason && <Text style={styles.rejected}>Motivo da recusa: {i.rejectionReason}</Text>}
              {i.disputed && !i.paid && <Text style={styles.muted}>Em análise pela locadora. Este valor não é cobrado até a decisão.</Text>}
              {!i.paid && !i.disputed && i.proofStatus !== "pending_review" && (
                anyMethod(i) ? (
                  <Button label={i.proofStatus === "rejected" ? "Pagar ou reenviar comprovante" : asaasFor(i) || cardEnabled || gateways.length ? "Pagar agora" : "Pagar com PIX"} size="sm" onPress={() => openInstallment(i)} />
                ) : (
                  <Text style={styles.muted}>Não há meios de pagamento online disponíveis no momento.</Text>
                )
              )}
            </Card>
          ))}
          </View>
        )}
    </TenantPage>

      <Modal visible={!!open} animationType="slide" transparent onRequestClose={close}>
        <View style={styles.overlay}>
          <View style={[styles.sheet, { paddingBottom: insets.bottom + Spacing.lg }, wide && styles.sheetWide]}>
            <View style={styles.rowBetween}>
              <Text style={styles.sheetTitle}>{cardPaid ? "Pagamento confirmado" : step === "sent" ? "Comprovante enviado" : step === "proof" ? "Confira o comprovante" : "Escolha como pagar"}</Text>
              <TouchableOpacity onPress={close} disabled={sending} accessibilityRole="button" accessibilityLabel="Fechar">
                <X color={Colors.textMuted} size={24} />
              </TouchableOpacity>
            </View>

            <ScrollView contentContainerStyle={{ gap: Spacing.md, paddingTop: Spacing.md }}>
              {cardPaid && (
                <>
                  <View style={styles.paidBox}>
                    <Check color={Colors.success} size={28} />
                    <Text style={styles.body}>Pagamento confirmado. A parcela já consta como paga e o recibo foi enviado para o seu e-mail.</Text>
                  </View>
                  <Button label="Concluir" onPress={() => setOpen(null)} />
                </>
              )}

              {open && !cardPaid && step === "pix" && (
                <>
                  <View style={{ alignItems: "center", gap: 4 }}>
                    <Text style={styles.label}>Total a pagar hoje</Text>
                    <Text style={styles.total}>{money(open.total)}</Text>
                    <Text style={styles.muted}>
                      {open.label} · vencimento {date(open.dueDate)}
                    </Text>
                    {open.fee + open.interest > 0 && (
                      <Text style={styles.muted}>
                        Parcela {money(open.amount)} + multa {money(open.fee)} + juros {money(open.interest)}
                      </Text>
                    )}
                  </View>

                  {asaasFor(open) && activeRental && (
                    <AsaasPay installment={open} rentalId={activeRental.id} methods={asaasMethods} onPaid={() => { setCardPaid(true); refresh(); }} />
                  )}
                  {asaasFor(open) && (ipFor(open) || pixFor(open)) && <Text style={styles.or}>ou</Text>}

                  {ipFor(open) && (
                    <View style={styles.cardBox}>
                      <Text style={styles.cardTitle}>Cartão de crédito ou débito</Text>
                      <Text style={styles.muted}>Pague com cartão em até 12x ou Pix pela InfinitePay. A confirmação é automática, sem enviar comprovante.</Text>
                      <Button label={cardBusy ? "Abrindo pagamento..." : "Pagar com cartão (InfinitePay)"} loading={cardBusy && !card} icon={<CreditCard color={Colors.text} size={18} />} onPress={payWithCard} />
                      {!card?.gateway && card?.installmentId === open.id && (
                        <Button label={cardBusy ? "Verificando..." : "Já paguei — verificar pagamento"} variant="outline" size="sm" disabled={cardBusy} onPress={() => checkCard(false)} />
                      )}
                    </View>
                  )}

                  {gateways.length > 0 && (asaasFor(open) || ipFor(open)) && <Text style={styles.or}>ou</Text>}
                  {gateways.length > 0 && (
                    <View style={styles.cardBox}>
                      <Text style={styles.cardTitle}>Pix, cartão ou boleto</Text>
                      <Text style={styles.muted}>Pague pelo link seguro. Cartão em até 12x. A confirmação é automática, sem enviar comprovante.</Text>
                      {gateways.map((g) => (
                        <Button key={g} label={cardBusy ? "Abrindo pagamento..." : `Pagar com ${GATEWAY_LABEL[g]}`} loading={cardBusy && !card} variant={g === gateways[0] ? "primary" : "outline"} icon={<CreditCard color={Colors.text} size={18} />} onPress={() => payWithGateway(g)} />
                      ))}
                      {card?.gateway && card.installmentId === open.id && (
                        <Button label={cardBusy ? "Verificando..." : "Já paguei — verificar pagamento"} variant="outline" size="sm" disabled={cardBusy} onPress={() => checkCard(false)} />
                      )}
                    </View>
                  )}

                  {(ipFor(open) || gateways.length > 0) && pixFor(open) && <Text style={styles.or}>ou</Text>}

                  {!anyMethod(open) && <Text style={styles.body}>Não há meios de pagamento online disponíveis no momento. Fale com a {brandName}.</Text>}

                  {pixFor(open) && (
                  <>
                  <Text style={styles.cardTitle}>Pix direto · envio de comprovante</Text>
                  <Text style={styles.muted}>O valor cai na conta da {brandName}. Depois de pagar, envie o comprovante: a parcela é baixada após a conferência.</Text>
                  {open.pixCode ? (
                    <>
                      <View style={styles.qr} accessibilityLabel={`QR Code PIX de ${money(open.total)}`}>
                        <QRCode value={open.pixCode} size={200} backgroundColor="#FFFFFF" color="#000000" />
                      </View>
                      <Text style={[styles.muted, { textAlign: "center" }]}>
                        Leia o QR Code no app do seu banco ou copie o código.{summary?.pix?.name ? ` Recebedor: ${summary.pix.name}.` : ""}
                      </Text>
                      <Text selectable style={styles.code} numberOfLines={3}>
                        {open.pixCode}
                      </Text>
                      <Button label={copied ? "Código copiado" : "Copiar código PIX"} icon={copied ? <Check color={Colors.text} size={18} /> : <Copy color={Colors.text} size={18} />} onPress={copy} />
                    </>
                  ) : null}

                  <View style={styles.divider} />
                  <Text style={styles.cardTitle}>Já pagou?</Text>
                  <Text style={styles.muted}>Envie o comprovante. A parcela fica "Em análise" até a {brandName} confirmar.</Text>
                  <View style={{ flexDirection: "row", gap: Spacing.sm }}>
                    <Button label="Tirar foto" variant="outline" size="sm" icon={<Camera color={Colors.text} size={16} />} onPress={() => pick("camera")} style={{ flex: 1 }} />
                    <Button label="Galeria" variant="outline" size="sm" icon={<ImageIcon color={Colors.text} size={16} />} onPress={() => pick("gallery")} style={{ flex: 1 }} />
                  </View>
                  <Button label="Anexar arquivo (PDF, JPG ou PNG)" variant="outline" size="sm" onPress={pickFile} />
                  </>
                  )}
                </>
              )}

              {open && step === "proof" && image && (
                <>
                  {image.startsWith("pdf:") ? <Text style={styles.body}>Comprovante PDF anexado.</Text> : <Image source={{ uri: image }} style={styles.preview} accessibilityRole="image" accessibilityLabel="Prévia do comprovante" />}
                  <Text style={[styles.muted, { textAlign: "center" }]}>Valor, data e recebedor precisam estar legíveis.</Text>
                  <Button label={sending ? "Enviando..." : `Enviar comprovante de ${money(open.total)}`} loading={sending} onPress={send} />
                  <Button label="Escolher outra imagem" variant="ghost" disabled={sending} onPress={() => setStep("pix")} />
                </>
              )}

              {step === "sent" && (
                <>
                  <Text style={styles.body}>A {brandName} vai conferir e você será avisado quando o pagamento for confirmado.</Text>
                  <Button label="Concluir" onPress={() => setOpen(null)} />
                </>
              )}

              {message && (
                <Text style={styles.rejected} accessibilityRole="alert">
                  {message}
                </Text>
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}

const makeStyles = (Colors: ThemeColors) =>
  StyleSheet.create({
  list: { flexDirection: "row", flexWrap: "wrap", gap: Spacing.s12 },
  itemWide: { width: undefined, flexBasis: "48%", flexGrow: 1 },
  rowBetween: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: Spacing.sm, flexWrap: "wrap" },
  cardTitle: { ...Type.heading, color: Colors.text },
  muted: { ...Type.small, color: Colors.textMuted, flexShrink: 1 },
  body: { ...Type.body, color: Colors.text },
  amount: { ...Type.money, fontSize: 18, color: Colors.text },
  rejected: { color: Colors.danger, fontSize: 13, lineHeight: 18 },
  overlay: { flex: 1, backgroundColor: Colors.overlay, justifyContent: "flex-end", alignItems: "center" },
  sheetWide: { maxWidth: 520, borderRadius: Radius.xl, marginVertical: "auto", borderWidth: 1 },
  sheet: { width: "100%", maxHeight: "92%", backgroundColor: Colors.surface, borderTopLeftRadius: Radius.xl, borderTopRightRadius: Radius.xl, padding: Spacing.lg, borderTopWidth: 1, borderColor: Colors.border },
  sheetTitle: { color: Colors.text, fontSize: 18, fontWeight: "700" },
  label: { color: Colors.textMuted, fontSize: 12, textTransform: "uppercase", letterSpacing: 0.5 },
  total: { ...Type.money, fontSize: 32, lineHeight: 38, color: Colors.text },
  qr: { alignSelf: "center", padding: 12, backgroundColor: "#FFFFFF", borderRadius: Radius.md },
  code: { color: Colors.textMuted, fontFamily: "monospace", fontSize: 11, backgroundColor: Colors.card, borderRadius: Radius.md, borderWidth: 1, borderColor: Colors.border, padding: Spacing.md },
  cardBox: { gap: Spacing.s12, padding: Spacing.md, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.brandBorder, backgroundColor: Colors.brandTint },
  or: { ...Type.label, color: Colors.textSubtle, textAlign: "center" },
  paidBox: { alignItems: "center", gap: Spacing.s12, padding: Spacing.lg, borderRadius: Radius.lg, borderWidth: 1, borderColor: Colors.successBorder, backgroundColor: Colors.successSoft },
  divider: { height: 1, backgroundColor: Colors.border },
  preview: { width: "100%", height: 320, borderRadius: Radius.md, backgroundColor: Colors.card, resizeMode: "contain" },
});

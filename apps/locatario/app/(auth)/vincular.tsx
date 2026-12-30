import { useState } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Button } from "../../components/ui/Button";
import { whatsappUrl } from "../../constants/company";
import { Spacing, Type } from "../../constants/theme";
import { useTheme } from "../../context/ThemeProvider";
import { useLocatario } from "../../hooks/useLocatario";
import { useBrandName } from "../../context/OrgProvider";

/**
 * Conta sem cadastro ligado nesta locadora: e-mail não confirmado, ou CPF/e-mail diferentes dos que a locadora tem.
 * Sem o vínculo o servidor não aceita pedido nenhum: a saída é conferir o cadastro com a equipe.
 */
export default function VincularScreen() {
  const brandName = useBrandName();
  const { session, refresh, signOut } = useLocatario();
  const { colors } = useTheme();
  const [checking, setChecking] = useState(false);
  const confirmed = Boolean(session?.user.email_confirmed_at);

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
      <View style={styles.body}>
        <Text style={[styles.title, { color: colors.text }]}>{confirmed ? "Falta ligar sua conta ao cadastro" : "Confirme seu e-mail"}</Text>
        <Text style={[styles.text, { color: colors.textMuted }]}>
          {confirmed
            ? `Não encontramos um cadastro da ${brandName} com o CPF e o e-mail desta conta (${session?.user.email}). Peça para a equipe conferir esses dois dados e depois toque em "Verificar cadastro novamente".`
            : `Enviamos um link para ${session?.user.email}. Abra o e-mail, toque no link e volte aqui.`}
        </Text>
        <Button
          label={checking ? "Verificando..." : "Verificar cadastro novamente"}
          loading={checking}
          onPress={async () => {
            setChecking(true);
            await refresh();
            setChecking(false);
          }}
        />
        <Button label={`Falar com a ${brandName} no WhatsApp`} variant="outline" onPress={() => Linking.openURL(whatsappUrl(undefined, `Olá, ${brandName}! Criei minha conta no app com o e-mail ${session?.user.email ?? ""} e preciso ligar ao meu cadastro.`))} />
        <Button label="Sair" variant="ghost" onPress={signOut} />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  body: { flex: 1, justifyContent: "center", padding: Spacing.xl, gap: Spacing.md, maxWidth: 520, width: "100%", alignSelf: "center" },
  title: { ...Type.display, fontSize: 24, lineHeight: 30 },
  text: { fontSize: 15, lineHeight: 22, marginBottom: Spacing.sm },
});

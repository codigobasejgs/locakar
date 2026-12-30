import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Spacing, type ThemeColors } from "../../constants/theme";
import { useTheme } from "../../context/ThemeProvider";
import { useLocatario } from "../../hooks/useLocatario";
import { useThemedStyles } from "../../hooks/useThemedStyles";
import { supabase } from "../../services/supabase";

/** Aberta pelo link de "Esqueci minha senha": o link já identificou a conta, falta a senha nova. */
export default function NovaSenhaScreen() {
  const { colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { session, recovered, signOut } = useLocatario();
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    setError(null);
    if (password.length < 8) return setError("A senha precisa ter pelo menos 8 caracteres.");
    if (password !== again) return setError("As duas senhas estão diferentes.");
    setSaving(true);
    const { error: err } = await supabase.auth.updateUser({ password });
    setSaving(false);
    if (err) return setError(/different|same/i.test(err.message) ? "Escolha uma senha diferente da anterior." : "Não foi possível salvar. Peça um novo link em \"Esqueci minha senha\" e tente de novo.");
    recovered();
  };

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.body}>
        <Text style={styles.title} accessibilityRole="header">Crie sua nova senha</Text>
        <Text style={styles.text}>Conta {session?.user.email ?? ""}.</Text>
        <Input label="Nova senha" placeholder="Pelo menos 8 caracteres" secureTextEntry autoComplete="new-password" textContentType="newPassword" value={password} onChangeText={setPassword} />
        <Input label="Repita a nova senha" placeholder="Digite de novo" secureTextEntry autoComplete="new-password" textContentType="newPassword" value={again} onChangeText={setAgain} onSubmitEditing={save} />
        {error && <Text style={{ color: colors.danger, fontSize: 14 }} accessibilityRole="alert">{error}</Text>}
        <Button label="Salvar e entrar" size="lg" loading={saving} onPress={save} />
        <Button label="Cancelar e sair" variant="ghost" disabled={saving} onPress={signOut} />
      </View>
    </SafeAreaView>
  );
}

const makeStyles = (Colors: ThemeColors) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: Colors.background },
    body: { flex: 1, justifyContent: "center", paddingHorizontal: Spacing.lg, gap: Spacing.md, maxWidth: 480, width: "100%", alignSelf: "center" },
    title: { fontSize: 26, fontWeight: "700", color: Colors.text },
    text: { fontSize: 14, color: Colors.textMuted, lineHeight: 20 },
  });

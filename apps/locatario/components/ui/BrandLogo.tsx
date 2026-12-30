import { Image, Text, View, type ImageStyle, type StyleProp } from "react-native";
import { useTheme } from "../../context/ThemeProvider";

/** Logo da locadora aberta. Sem logo cadastrado aparece o nome dela, nunca a marca de outra. */
export function BrandLogo({ style }: { style: StyleProp<ImageStyle> }) {
  const { logoSource, brandName, colors } = useTheme();
  if (logoSource) return <Image source={logoSource} style={style} resizeMode="contain" accessibilityRole="image" accessibilityLabel={brandName} />;
  return (
    <View style={{ flexShrink: 1, minHeight: 40, justifyContent: "center", maxWidth: 220 }}>
      <Text numberOfLines={2} style={{ color: colors.text, fontSize: 18, lineHeight: 22, fontWeight: "800" }}>{brandName}</Text>
    </View>
  );
}

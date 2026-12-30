import type { Metadata } from "next";

// O endereço carrega um código de acesso: não indexar nem repassar a sites externos.
export const metadata: Metadata = { title: { absolute: "Cotação de aluguel" }, robots: { index: false, follow: false }, referrer: "no-referrer" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}

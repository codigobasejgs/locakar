import { MessageCircle } from "lucide-react";
import { brandTokens } from "@/lib/contrast";

export interface PublicBrand { name: string; logo?: string | null; primary?: string | null; whatsapp?: string | null }

/** Moldura das páginas que o cliente da locadora abre sem login: marca da locadora, conteúdo e contato. */
export function PublicShell({ brand, label, question, children }: { brand?: PublicBrand; label: string; question?: string; children: React.ReactNode }) {
  const phone = (brand?.whatsapp ?? "").replace(/\D/g, "");
  return (
    <main className="min-h-dvh bg-ink px-4 pb-[max(2.5rem,env(safe-area-inset-bottom))] pt-[max(1.25rem,env(safe-area-inset-top))] text-white" style={brandTokens({ primary: brand?.primary ?? "#2563eb" }, "dark") ?? undefined}>
      <div className="mx-auto max-w-3xl">
        <header className="mb-8 flex items-center justify-between gap-4 border-b border-line pb-4">
          {brand?.logo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={brand.logo} alt={brand.name} className="h-10 w-auto max-w-44 object-contain" />
          ) : <span className="font-display text-lg font-bold">{brand?.name ?? ""}</span>}
          <span className="text-right text-sm text-muted">{label}</span>
        </header>
        {children}
        {phone && (
          <p className="mt-10 border-t border-line pt-5 text-sm">
            <a href={`https://wa.me/${phone.startsWith("55") ? phone : `55${phone}`}?text=${encodeURIComponent(question ?? `Olá, ${brand!.name}! Tenho uma dúvida.`)}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center gap-2 text-zinc-300 underline-offset-4 hover:underline"><MessageCircle className="size-4" aria-hidden /> Dúvidas? Fale com a {brand!.name}</a>
          </p>
        )}
      </div>
    </main>
  );
}

export function PublicMessage({ title, text, tone = "info", children }: { title: string; text?: string; tone?: "info" | "ok" | "warn"; children?: React.ReactNode }) {
  return (
    <div role="status" className={`rounded-2xl border p-6 sm:p-8 ${tone === "ok" ? "border-emerald-400/30 bg-emerald-400/[0.06]" : tone === "warn" ? "border-amber-400/30 bg-amber-400/[0.06]" : "border-line bg-panel"}`}>
      <h1 className="font-display text-xl font-semibold text-balance">{title}</h1>
      {text && <p className="mt-2 max-w-prose text-sm text-zinc-300">{text}</p>}
      {children}
    </div>
  );
}

export const PublicError = ({ children }: { children: React.ReactNode }) => <p role="alert" className="rounded-xl border border-red-400/30 bg-red-400/[0.08] px-3 py-2 text-sm text-red-200">{children}</p>;
export const PublicLoading = ({ label }: { label: string }) => <div className="h-72 animate-pulse rounded-2xl bg-white/[0.04]" aria-busy="true" aria-label={label} />;

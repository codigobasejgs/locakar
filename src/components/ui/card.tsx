import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";

export function Card({ className, ...props }: React.ComponentProps<"div">) {
  return <div className={cn("rounded-2xl border border-line bg-panel", className)} {...props} />;
}

export function CardHeader({
  title,
  description,
  action,
  className,
  tour,
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
  /** Alvo do tour guiado (data-tour). */
  tour?: string;
}) {
  return (
    <div data-tour={tour} className={cn("flex flex-wrap items-start justify-between gap-3 px-5 pt-5", className)}>
      <div>
        <h2 className="font-display text-base font-semibold">{title}</h2>
        {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
      </div>
      {action}
    </div>
  );
}

export function StatCard({
  label,
  value,
  icon: Icon,
  hint,
  accent,
  href,
  formula,
}: {
  label: string;
  value: React.ReactNode;
  icon: LucideIcon;
  hint?: React.ReactNode;
  accent?: boolean;
  /** Abre a lista que explica o número. */
  href?: string;
  /** Como a conta é feita, em uma frase. */
  formula?: string;
}) {
  return (
    <Card
      className={cn(
        "group relative overflow-hidden p-4 transition-all duration-300 hover:-translate-y-0.5 hover:border-line-strong sm:p-5",
        accent && "border-magenta/30 bg-gradient-to-br from-brand-deep/30 via-panel to-panel",
      )}
    >
      <div className="pointer-events-none absolute -right-10 -top-10 size-28 rounded-full bg-magenta/10 blur-2xl transition-opacity duration-300 group-hover:opacity-100 sm:opacity-60" />
      <div className="relative flex items-start justify-between gap-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted">{href ? <Link href={href} className="after:absolute after:-inset-5 after:rounded-2xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-brand-soft">{label}</Link> : label}</p>
        <span className="grid size-8 place-items-center rounded-lg bg-magenta/12 text-brand-soft ring-1 ring-magenta/25">
          <Icon className="size-4" aria-hidden />
        </span>
      </div>
      <p className="relative mt-3 font-display text-base font-semibold tabular-nums min-[420px]:text-xl sm:text-2xl">{value}</p>
      {hint && <p className="relative mt-1 text-xs text-zinc-500">{hint}</p>}
      {formula && (
        <details className="relative z-10 mt-1 w-fit text-xs text-muted">
          <summary className="cursor-pointer underline-offset-2 hover:underline" aria-label={`Como ${label.toLowerCase()} é calculado`}>Como é calculado</summary>
          <p className="mt-1 leading-relaxed">{formula}</p>
        </details>
      )}
    </Card>
  );
}

export function EmptyState({ title, description }: { title: string; description?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-1 px-6 py-14 text-center">
      <p className="font-medium text-zinc-200">{title}</p>
      {description && <p className="text-sm text-muted">{description}</p>}
    </div>
  );
}

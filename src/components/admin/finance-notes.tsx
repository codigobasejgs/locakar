"use client";

import Link from "next/link";
import { Card } from "@/components/ui/card";
import { ROUTES } from "@/lib/constants";
import { FINANCE_HELP, financeSummary, finesWithoutPayer, possibleDoubleCosts } from "@/lib/finance";
import { formatCurrency } from "@/lib/utils";
import type { Collections } from "@/repositories/types";

/** Como cada número é calculado e o que ainda precisa de conferência no período. */
export function FinanceNotes({ data, from, to }: { data: Collections; from?: string; to?: string }) {
  const s = financeSummary(data, from, to);
  const fines = finesWithoutPayer(data, from, to);
  const doubles = possibleDoubleCosts(data);
  const checks = [
    s.estimados > 0 && { key: "est", text: `${s.estimados} recebimento(s) sem data ou valor do pagamento: ${formatCurrency(s.valorEstimado)} são estimativa.`, href: ROUTES.payments, action: "Conferir pagamentos" },
    fines.length > 0 && { key: "fines", text: `${fines.length} multa(s) paga(s) sem dizer quem pagou: ficam fora das despesas.`, href: ROUTES.fines, action: "Informar quem pagou" },
    doubles.length > 0 && { key: "dup", text: `${doubles.length} nota(s) parecem repetir um serviço da Oficina (${formatCurrency(doubles.reduce((a, d) => a + d.amount, 0))}).`, href: ROUTES.expenses, action: "Ligar nota à manutenção" },
  ].filter((x) => !!x);

  return (
    <Card className="mt-4 p-4 text-sm">
      {checks.length > 0 && (
        <ul className="mb-3 space-y-2" aria-label="Pendências de conferência">
          {checks.map((c) => (
            <li key={c.key} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-lg border border-amber-400/25 bg-amber-400/[0.06] px-3 py-2 text-amber-100">
              <span>{c.text}</span>
              <Link href={c.href} className="inline-flex min-h-6 items-center font-semibold underline underline-offset-4">{c.action}</Link>
            </li>
          ))}
        </ul>
      )}
      <details>
        <summary className="cursor-pointer font-semibold">Como estes números são calculados</summary>
        <dl className="mt-3 grid gap-3 sm:grid-cols-2">
          {([["Previsto", FINANCE_HELP.previsto], ["Receitas", FINANCE_HELP.receitas], ["Despesas", FINANCE_HELP.despesas], ["Saldo", FINANCE_HELP.saldo]] as const).map(([term, text]) => (
            <div key={term}>
              <dt className="font-medium">{term}</dt>
              <dd className="text-muted">{text}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-muted">
          No período: {formatCurrency(s.recebido)} recebidos, dos quais {formatCurrency(s.encargos)} são multa e juros; {formatCurrency(s.descontos)} de desconto; {formatCurrency(s.estornos)} estornados.
        </p>
      </details>
    </Card>
  );
}

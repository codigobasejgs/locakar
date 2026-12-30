"use client";

import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Card, CardHeader } from "@/components/ui/card";
import { pinnedOrg } from "@/lib/org-path";
import { RECEIPT_STATE, previewReceipts, type ReceiptLink } from "@/lib/receipts-preview";
import { getSupabase } from "@/lib/supabase/client";
import { isSupabaseEnabled } from "@/lib/supabase/env";
import { formatCurrency, formatDate, todaySP } from "@/lib/utils";
import type { Rental } from "@/types";

/** Locação encerrada com parcela em aberto: mostra o que é previsão, dívida e o que precisa de conferência. Só leitura. */
export function ReceiptsPreview({ rental }: { rental: Rental }) {
  const [links, setLinks] = useState<ReceiptLink[] | null>(isSupabaseEnabled ? null : []), [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!isSupabaseEnabled) return;
    let alive = true;
    const db = getSupabase(), org = pinnedOrg();
    Promise.all([
      db.from("payment_transactions").select("receipt_id,status,provider").eq("organization_id", org).eq("rental_id", rental.id),
      db.from("auto_pix_charges").select("receipt_id,status").eq("organization_id", org).eq("rental_id", rental.id),
    ]).then(([tx, auto]) => { if (!alive) return; if (tx.error) return setFailed(true); setLinks([...(tx.data ?? []), ...(auto.data ?? [])] as ReceiptLink[]); }, () => alive && setFailed(true));
    return () => { alive = false; };
  }, [rental.id]);
  const p = previewReceipts(rental, links ?? [], todaySP());
  if ((rental.status !== "finished" && rental.status !== "cancelled") || !p.openCount) return null;
  return (
    <Card className="no-print mb-4" data-testid="receipts-preview">
      <CardHeader title="Parcelas em aberto de locação encerrada" description="Prévia para conferência. Nada é alterado aqui." />
      <div className="overflow-x-auto p-3 sm:p-5">
        {failed && <p role="alert" className="mb-3 text-sm text-amber-300">Não foi possível ler as cobranças emitidas. Trate os estados abaixo como incompletos.</p>}
        {!links && !failed ? <p role="status" className="text-sm text-muted">Conferindo cobranças…</p> : (
          <table className="w-full min-w-[34rem] text-left text-sm tabular-nums">
            <thead className="text-xs text-muted"><tr>{["Situação", "Parcelas", "Vencimentos", "Total"].map((h) => <th key={h} scope="col" className="pb-2 pr-3 font-semibold">{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-line">{p.rows.map((r) => (
              <tr key={r.state}><td className="py-2 pr-3"><span className="flex flex-wrap items-center gap-2 font-medium">{RECEIPT_STATE[r.state].label}{r.review && <Badge tone="warning">Conferir</Badge>}</span><span className="block text-xs text-muted">{RECEIPT_STATE[r.state].note}</span></td><td className="pr-3">{r.count}</td><td className="pr-3">{formatDate(r.first)}{r.last !== r.first && ` a ${formatDate(r.last)}`}</td><td>{formatCurrency(r.cents / 100)}{r.unknown > 0 && <span className="block text-xs text-amber-300">{r.unknown} sem valor conhecido</span>}</td></tr>
            ))}</tbody>
          </table>
        )}
        <p className="mt-3 text-sm text-muted">Em aberto: {p.openCount} parcela(s), {formatCurrency(p.openCents / 100)}. Vencem depois do fim do contrato: {p.afterEnd}. Para cancelar uma parcela, use Pagamentos, uma decisão por vez.</p>
      </div>
    </Card>
  );
}

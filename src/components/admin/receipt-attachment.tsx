"use client";

import { ExternalLink, FileUp, Loader2, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { orgPath } from "@/lib/org-path";
import { getSupabase } from "@/lib/supabase/client";
import { isSupabaseEnabled } from "@/lib/supabase/env";

const BUCKET = "comprovantes";
const MAX_BYTES = 10 * 1024 * 1024;
const ACCEPT = "image/jpeg,image/png,image/webp,application/pdf";

/** Abre o anexo privado por link temporário (10 min). */
export async function openReceipt(path: string) {
  const { data, error } = await getSupabase().storage.from(BUCKET).createSignedUrl(path, 600);
  if (error || !data?.signedUrl) return void toast.error("Não foi possível abrir o anexo.");
  window.open(data.signedUrl, "_blank", "noopener,noreferrer");
}

/**
 * Anexo de comprovante/nota fiscal (foto ou PDF) no bucket privado "comprovantes", na pasta da locadora.
 * Guarda só o caminho; a leitura é sempre por link temporário.
 */
export function ReceiptAttachment({ folder, value, onChange }: { folder: string; value?: string; onChange: (path: string | undefined) => void }) {
  const [busy, setBusy] = useState(false);
  if (!isSupabaseEnabled) return <p className="text-xs text-muted">Anexos disponíveis com o banco de dados conectado.</p>;

  const upload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!ACCEPT.split(",").includes(file.type)) return void toast.error("Envie foto (JPG, PNG, WEBP) ou PDF.");
    if (file.size > MAX_BYTES) return void toast.error("Arquivo acima de 10 MB.");
    setBusy(true);
    try {
      const ext = file.type === "application/pdf" ? "pdf" : (file.name.split(".").pop() || "jpg").toLowerCase().replace(/[^a-z0-9]/g, "");
      const path = await orgPath(`${folder}/${Date.now()}.${ext}`);
      const { error } = await getSupabase().storage.from(BUCKET).upload(path, file, { upsert: false, contentType: file.type });
      if (error) throw error;
      onChange(path);
      toast.success("Anexo enviado.");
    } catch {
      toast.error("Não foi possível enviar o anexo. Tente novamente.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {value ? (
        <>
          <Button type="button" size="sm" variant="outline" onClick={() => openReceipt(value)}>
            <ExternalLink /> Ver anexo
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => onChange(undefined)} aria-label="Remover anexo">
            <X /> Remover
          </Button>
        </>
      ) : (
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-line px-3 py-2 text-sm hover:bg-white/5">
          {busy ? <Loader2 className="size-4 animate-spin" /> : <FileUp className="size-4" />}
          {busy ? "Enviando…" : "Anexar comprovante ou nota"}
          <input type="file" accept={ACCEPT} className="sr-only" disabled={busy} onChange={upload} />
        </label>
      )}
    </div>
  );
}

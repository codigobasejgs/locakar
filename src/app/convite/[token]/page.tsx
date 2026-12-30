"use client";

import { CheckCircle2, LogOut, ShieldAlert, UserPlus } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/form";
import { ROLE_LABEL } from "@/lib/permissions";
import { PLATFORM } from "@/lib/platform";
import { getSupabase } from "@/lib/supabase/client";
import { isSupabaseEnabled } from "@/lib/supabase/env";
import type { OrgRole } from "@/types";

interface InviteInfo {
  email: string;
  role: OrgRole;
  orgName: string;
}

/** Convite de equipe: quem já tem conta entra e aceita; quem não tem cria a senha aqui mesmo, com o e-mail convidado. */
export default function ConvitePage() {
  const { token } = useParams<{ token: string }>();
  const [info, setInfo] = useState<InviteInfo | null | undefined>(undefined);
  /** undefined = verificando; null = sem sessão. */
  const [session, setSession] = useState<string | null | undefined>(undefined);
  const [create, setCreate] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/platform/invite?token=${encodeURIComponent(token)}`)
      .then(async (r) => {
        if (!r.ok) {
          const j = await r.json().catch(() => ({}));
          throw new Error(j.error || "Convite inválido.");
        }
        return r.json();
      })
      .then(setInfo)
      .catch((e: Error) => {
        setError(e.message);
        setInfo(null);
      });
    if (!isSupabaseEnabled) return;
    getSupabase().auth.getUser().then(({ data }) => setSession(data.user?.email ?? null), () => setSession(null));
  }, [token]);

  const accept = async () => {
    setLoading(true);
    setProblem(null);
    try {
      const res = await fetch("/api/platform/invite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Não foi possível aceitar o convite.");
      // Navegação completa: recarrega a sessão e a locadora ativa do zero.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/admin");
    } catch (err) {
      setProblem((err as Error).message);
      setLoading(false);
    }
  };

  const enter = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const password = String(new FormData(e.currentTarget).get("password")), auth = getSupabase().auth;
    setLoading(true);
    setProblem(null);
    setNotice(null);
    const { data, error: err } = create
      ? await auth.signUp({ email: info!.email, password, options: { emailRedirectTo: window.location.href } })
      : await auth.signInWithPassword({ email: info!.email, password });
    if (err || (create && data.user?.identities?.length === 0)) {
      setProblem(create ? "Não foi possível criar a conta. Se ela já existe, escolha \"Já tenho conta\"." : "Senha incorreta, ou e-mail ainda não confirmado.");
      return setLoading(false);
    }
    if (!data.session) {
      setNotice("Enviamos um link de confirmação para o seu e-mail. Confirme e volte por este mesmo convite.");
      setCreate(false);
      return setLoading(false);
    }
    setSession(info!.email);
    await accept();
  };

  const mine = Boolean(info && session && session.toLowerCase() === info.email.toLowerCase());

  return (
    <main className="grid min-h-dvh place-items-center bg-ink px-4 py-12 text-white">
      <div className="w-full max-w-md text-center">
        {info === undefined && <div className="h-64 animate-pulse rounded-2xl bg-white/[0.04]" aria-busy="true" aria-label="Verificando o convite" />}

        {error && (
          <div className="rounded-2xl border border-line bg-surface p-6">
            <ShieldAlert className="mx-auto size-12 text-red-400" aria-hidden />
            <h1 className="mt-4 font-display text-xl font-bold">Convite não disponível</h1>
            <p className="mt-2 text-sm text-zinc-400">{error}</p>
            <Button asChild className="mt-6 w-full" variant="outline">
              <Link href="/admin/login">Ir para o login</Link>
            </Button>
          </div>
        )}

        {info && (
          <div className="rounded-2xl border border-line bg-surface p-6">
            <div className="mx-auto grid size-12 place-items-center rounded-2xl bg-blue-500/15 text-blue-400">
              <UserPlus className="size-6" aria-hidden />
            </div>
            <h1 className="mt-4 font-display text-xl font-bold">Convite de equipe</h1>
            <p className="mt-2 text-sm text-zinc-300">
              Você foi convidado para acessar <strong>{info.orgName}</strong> na função de <strong>{ROLE_LABEL[info.role] ?? info.role}</strong>.
            </p>
            <p className="mt-1 break-all text-xs text-muted">Destinado a: {info.email}</p>

            {problem && <p role="alert" className="mt-4 rounded-xl border border-red-400/25 bg-red-400/[0.08] px-3 py-2 text-sm text-red-200">{problem}</p>}
            {notice && <p role="status" className="mt-4 rounded-xl border border-amber-400/25 bg-amber-400/[0.08] px-3 py-2 text-sm text-amber-200">{notice}</p>}

            {session === undefined && isSupabaseEnabled ? (
              <div className="mt-6 h-12 animate-pulse rounded-xl bg-white/[0.04]" />
            ) : mine ? (
              <Button onClick={accept} disabled={loading} size="lg" className="mt-6 w-full">
                <CheckCircle2 className="size-4" /> {loading ? "Confirmando..." : "Aceitar e entrar"}
              </Button>
            ) : session ? (
              <div className="mt-6 space-y-3">
                <p className="text-sm text-amber-200">Você está conectado como <span className="break-all">{session}</span>. Este convite é de outro e-mail.</p>
                <Button variant="outline" className="w-full" onClick={async () => { await getSupabase().auth.signOut(); setProblem(null); setSession(null); }}>
                  <LogOut className="size-4" /> Sair e usar {info.email}
                </Button>
              </div>
            ) : (
              <form onSubmit={enter} className="mt-6 space-y-4 text-left">
                <Field label={create ? "Crie sua senha" : "Sua senha"} htmlFor="i-pass" required hint={create ? "Pelo menos 8 caracteres" : undefined}>
                  <Input id="i-pass" name="password" type="password" required minLength={create ? 8 : undefined} autoComplete={create ? "new-password" : "current-password"} className="h-11" />
                </Field>
                <Button type="submit" size="lg" className="w-full" disabled={loading}>{loading ? "Aguarde..." : create ? "Criar conta e aceitar" : "Entrar e aceitar"}</Button>
                <Button variant="ghost" className="w-full" onClick={() => { setCreate(!create); setProblem(null); }}>{create ? "Já tenho conta" : "Ainda não tenho conta"}</Button>
              </form>
            )}
          </div>
        )}

        <p className="mt-6 text-xs text-muted">{PLATFORM.name}</p>
      </div>
    </main>
  );
}

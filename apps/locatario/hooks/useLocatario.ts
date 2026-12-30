import { createContext, useContext } from "react";
import type { Session } from "@supabase/supabase-js";
import type { TenantRental, TenantSummary } from "../services/api";

export type TenantState =
  | "loading" // verificando sessão
  | "signed-out" // sem login
  | "unlinked" // logado, mas a conta não está ligada a um cadastro da LOCAKAR
  | "error" // sem internet no primeiro acesso (nada salvo no aparelho)
  | "ready"; // dados carregados (do servidor ou da última cópia salva)

interface LocatarioContextValue {
  session: Session | null;
  state: TenantState;
  summary: TenantSummary | null;
  /** Locação em andamento (ativa ou atrasada), senão a próxima, senão a mais recente. */
  activeRental: TenantRental | null;
  error: string | null;
  /** Mostrando a cópia salva no aparelho porque está sem internet. */
  offline: boolean;
  refreshing: boolean;
  /** Muda quando algo é atualizado (tempo real ou puxar para atualizar). */
  version: number;
  /** Entrou pelo link de "Esqueci minha senha" e ainda não criou a senha nova. */
  recovering: boolean;
  recovered: () => void;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
}

export const LocatarioContext = createContext<LocatarioContextValue | null>(null);

export function useLocatario() {
  const ctx = useContext(LocatarioContext);
  if (!ctx) throw new Error("useLocatario deve ser usado dentro de <LocatarioProvider>.");
  return ctx;
}

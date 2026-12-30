"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useOrgAppHead } from "@/components/pwa/org-app-head";
import { brandTokens } from "@/lib/contrast";
import { currentDemo, demoOrganization } from "@/lib/demo";
import { MODULES, type ModuleKey, type ModuleState } from "@/lib/modules";
import { planHasFeature, type PlanFeature, type PlanRow } from "@/lib/plans";
import { recoverOrg } from "@/lib/org-path";
import { getSupabase } from "@/lib/supabase/client";
import { isSupabaseEnabled } from "@/lib/supabase/env";
import type { OrgRole, OrgStatus, Organization } from "@/types";

export interface MembershipInfo {
  organization_id: string;
  role: OrgRole;
  status: OrgStatus;
  org: Organization;
}

interface OrgContextValue {
  org: Organization | null;
  role: OrgRole | null;
  status: OrgStatus | null;
  memberships: MembershipInfo[];
  /** Plano da locadora (nome + recursos). null = carregando ou sem assinatura (nada bloqueado). */
  plan: { id: string; name: string; entitlements: PlanRow["entitlements"] } | null;
  /** Módulos opcionais ligados. Vazio = todos desligados (nunca "libera na dúvida"). */
  modules: ModuleState;
  loading: boolean;
  switchOrg(orgId: string): Promise<void>;
  reload(): Promise<void>;
}

const OrgContext = createContext<OrgContextValue | null>(null);

const DEMO_ORG: Organization = {
  id: "00000000-0000-0000-0000-000000000001",
  slug: "locakar",
  name: "LOCAKAR",
  legal_name: "LOCAKAR LOCADORA LTDA",
  document: "00000000000191",
  email: "contato@locakar.com.br",
  phone: "19989615873",
  whatsapp: "19989615873",
  website: "https://www.locakar.com.br",
  address: "Av. Principal, 100",
  city: "Campinas",
  state: "SP",
  cep: "13000-000",
  status: "active",
  branding: { displayName: "LOCAKAR", primary: "#8b008b", secondary: "#600060", accent: "#a000a0", theme: "dark" },
  texts: {},
  onboarding: {},
  created_at: new Date().toISOString(),
};

const DEMO = currentDemo();
const START_ORG = DEMO ? demoOrganization(DEMO) : DEMO_ORG;

export function OrganizationProvider({ children }: { children: React.ReactNode }) {
  const [org, setOrg] = useState<Organization | null>(isSupabaseEnabled ? null : START_ORG);
  const [role, setRole] = useState<OrgRole | null>(isSupabaseEnabled ? null : "owner");
  const [status, setStatus] = useState<OrgStatus | null>(isSupabaseEnabled ? null : "active");
  const [memberships, setMemberships] = useState<MembershipInfo[]>([]);
  const [plan, setPlan] = useState<OrgContextValue["plan"]>(null);
  // Demonstração: todos os módulos à mostra, com exemplos e sem gravar.
  const [modules, setModules] = useState<ModuleState>(() => (isSupabaseEnabled ? {} : Object.fromEntries(MODULES.map((m) => [m.key, { enabled: true, settings: {} }]))));
  const [loading, setLoading] = useState(isSupabaseEnabled);

  const load = useCallback(async () => {
    if (!isSupabaseEnabled) return;
    try {
      const sb = getSupabase();
      let { data: m } = await sb.rpc("current_membership");
      let current = m as { organization_id: string; role: OrgRole; status: OrgStatus } | null;
      if (!current?.organization_id) {
        if (await recoverOrg()) {
          ({ data: m } = await sb.rpc("current_membership"));
          current = m as { organization_id: string; role: OrgRole; status: OrgStatus } | null;
        }
      }
      if (!current?.organization_id) return;
      const [{ data: o }, { data: mems }, { data: sub }, { data: mods }] = await Promise.all([
        sb.from("organizations").select("*").eq("id", current.organization_id).maybeSingle(),
        sb.from("memberships").select("organization_id, role, organizations(*)"),
        sb.from("subscriptions").select("plans(id, name, entitlements)").eq("organization_id", current.organization_id).maybeSingle(),
        sb.from("org_modules").select("module, enabled, settings").eq("organization_id", current.organization_id),
      ]);
      setModules(Object.fromEntries(((mods ?? []) as { module: ModuleKey; enabled: boolean; settings: Record<string, unknown> | null }[]).map((m) => [m.module, { enabled: m.enabled, settings: m.settings ?? {} }])));
      setPlan(((sub as { plans?: OrgContextValue["plan"] } | null)?.plans) ?? null);
      if (o) {
        setOrg(o as Organization);
        setRole(current.role);
        setStatus(current.status);
      }
      const list: MembershipInfo[] = ((mems ?? []) as unknown as { organization_id: string; role: OrgRole; organizations: Organization }[])
        .filter((r) => r.organizations)
        .map((r) => ({ organization_id: r.organization_id, role: r.role, status: r.organizations.status, org: r.organizations }));
      setMemberships(list);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    load().then(() => alive);
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel("locakar-org");
      channel.onmessage = () => window.location.reload();
    } catch {
      channel = null;
    }
    return () => {
      alive = false;
      channel?.close();
    };
  }, [load]);

  const switchOrg = useCallback(
    async (orgId: string) => {
      if (!isSupabaseEnabled) return;
      await getSupabase().rpc("set_active_organization", { p_org: orgId });
      // Outras abas abertas do painel recarregam na nova locadora (nunca gravam na antiga).
      try {
        new BroadcastChannel("locakar-org").postMessage(orgId);
      } catch {
        /* navegador sem BroadcastChannel: a conferência antes de gravar continua protegendo */
      }
      window.location.reload();
    },
    [],
  );

  const value = useMemo(
    () => ({ org, role, status, memberships, plan, modules, loading, switchOrg, reload: load }),
    [org, role, status, memberships, plan, modules, loading, switchOrg, load],
  );

  return <OrgContext.Provider value={value}>{children}</OrgContext.Provider>;
}

export function useOrganization() {
  const ctx = useContext(OrgContext);
  if (!ctx) throw new Error("useOrganization deve ser usado dentro de <OrganizationProvider>.");
  return ctx;
}

/** O plano da locadora libera o recurso? Enquanto carrega, libera (o servidor é quem bloqueia de verdade). */
export function usePlanFeature(f: PlanFeature) {
  const { plan } = useOrganization();
  return planHasFeature(plan?.entitlements, f);
}

/** Aplica os tokens CSS de marca da locadora (cores) sobre o shell. */
export function BrandingStyle({ theme }: { theme: "dark" | "light" }) {
  const { org } = useOrganization();
  const tokens = useMemo(() => brandTokens(org?.branding, theme), [org?.branding, theme]);
  // App de gestão instalável com nome e ícone da locadora ativa.
  useOrgAppHead("admin", isSupabaseEnabled ? org : null);
  if (!tokens) return null;
  const css = Object.entries(tokens).map(([k, v]) => `${k}:${v}!important;`).join("");
  return <style dangerouslySetInnerHTML={{ __html: `:root, .admin-shell { ${css} }` }} />;
}

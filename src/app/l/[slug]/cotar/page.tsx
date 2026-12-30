import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PublicMessage, PublicShell } from "@/components/public/shell";
import { globalDb, loadOrgBySlug } from "@/lib/server/org-context";
import { QuoteForm, type QuoteOptions } from "./quote-form";

/** Cotação pelo site da locadora. Só existe com o módulo ligado; preço e vaga vêm do banco. */
export const revalidate = 60;
type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const org = await loadOrgBySlug((await params).slug.toLowerCase());
  if (!org) return { title: "Locadora não encontrada", robots: { index: false } };
  const name = org.branding?.displayName || org.name;
  return { title: { absolute: `Cotação · ${name}` }, description: `Escolha datas e grupo de veículo e receba a cotação da ${name}.`, alternates: { canonical: `/l/${org.slug}/cotar` } };
}

export default async function QuotePage({ params }: Props) {
  const org = await loadOrgBySlug((await params).slug.toLowerCase());
  if (!org || org.status === "cancelled" || org.status === "suspended") notFound();
  const { data } = await globalDb().rpc("public_quote_options", { p_slug: org.slug }), options = data as QuoteOptions | null;
  const brand = { name: org.branding?.displayName || org.name, logo: org.branding?.logo, primary: org.branding?.primary, whatsapp: org.whatsapp || org.phone };
  return (
    <PublicShell brand={brand} label="Cotação de aluguel" question={`Olá, ${brand.name}! Quero uma cotação de aluguel.`}>
      {options?.groups.length ? <QuoteForm slug={org.slug} options={options} /> : <PublicMessage title="Cotação pelo site indisponível" text="Esta locadora atende por contato direto. Fale com a equipe para saber preço e disponibilidade." />}
    </PublicShell>
  );
}

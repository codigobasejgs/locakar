-- Proteção da renovação (itens 02 e 05): vale também se o site voltar à versão anterior, que calcula pela tabela do dia.
-- Depende só de 20261228100000_subscription_terms. Aditiva. Reversão: drop trigger platform_invoice_price_guard e drop function prepare_rollback.
begin;

/**
 * Fatura sem retrato de preço só é gravada pela versão anterior do site. Se ela cobra mais do que a condição garantida,
 * a gravação é recusada ANTES de existir cobrança no provedor. Nunca ajusta valor sozinho: ajustar aqui e cobrar outro valor lá seria pior.
 */
create or replace function public.platform_invoice_price_guard() returns trigger
language plpgsql security definer set search_path = '' as $$
declare t public.subscription_terms; o jsonb; n int;
begin
  if new.price_snapshot is not null then return new; end if;
  select * into t from public.subscription_terms where organization_id = new.organization_id and status = 'active';
  if t.id is not null then
    if t.plan_id = new.plan_id and t.guarantee in ('while_active', 'review') and new.amount_cents > t.price_cents then
      raise exception 'Preço contratado de % centavos: a cobrança de % não foi criada. Publique a versão que respeita o contrato ou decida no Super Admin.', t.price_cents, new.amount_cents using errcode = 'P0001';
    end if;
    return new;
  end if;
  select count(*) into n from public.subscription_terms where organization_id = new.organization_id;
  select s.signup_offer->'plans'->new.plan_id into o from public.subscriptions s where s.organization_id = new.organization_id;
  if n = 0 and o is not null and o->>'guarantee' in ('while_active', 'review') and new.amount_cents > (o->>'promo')::int then
    raise exception 'O teste começou com outra oferta: o preço precisa de decisão antes da cobrança.' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function public.platform_invoice_price_guard() from public, anon, authenticated;
drop trigger if exists platform_invoice_price_guard on public.platform_invoices;
create trigger platform_invoice_price_guard before insert on public.platform_invoices for each row execute function public.platform_invoice_price_guard();

commit;

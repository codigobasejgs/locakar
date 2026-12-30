-- Item 02: o preço da mensalidade segue o que a locadora aceitou, não a tabela do dia.
-- Aditiva: colunas novas anuláveis; a versão anterior do app continua gravando e baixando faturas.
begin;

-- Condição de continuidade da promoção. 'review' = o texto publicado não é claro: ninguém é reajustado sem decisão.
alter table public.plans add column if not exists promo_guarantee text not null default 'none'
  check (promo_guarantee in ('none', 'while_active', 'review'));
-- Evidência: a vitrine promete "mantém esse preço enquanto a assinatura estiver ativa" citando só o plano em destaque.
update public.plans set promo_guarantee = 'while_active' where id = 'completo' and promo_price_cents is not null and promo_guarantee = 'none';
update public.plans set promo_guarantee = 'review' where id <> 'completo' and promo_active and promo_price_cents < price_cents and promo_guarantee = 'none';

create table if not exists public.subscription_terms (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations(id) on delete cascade,
  version          int not null check (version > 0),
  plan_id          text not null references public.plans(id),
  price_cents      int not null check (price_cents between 0 and 10000000),
  list_price_cents int,
  currency         text not null default 'BRL' check (currency = 'BRL'),
  cycle            text not null default '30_days' check (cycle = '30_days'),
  kind             text not null check (kind in ('list', 'promo', 'custom')),
  guarantee        text not null check (guarantee in ('none', 'while_active', 'review')),
  status           text not null default 'active' check (status in ('active', 'superseded')),
  accepted_at      timestamptz not null,
  accepted_by      uuid,
  source           text not null check (source in ('checkout', 'backfill', 'decision')),
  evidence         jsonb not null default '{}'::jsonb,
  superseded_at    timestamptz,
  created_at       timestamptz not null default now(),
  unique (organization_id, version)
);
create unique index if not exists subscription_terms_one_active on public.subscription_terms (organization_id) where status = 'active';

-- Termo aceito não muda: só pode ser encerrado por outra versão.
create or replace function public.subscription_terms_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (to_jsonb(new) - 'status' - 'superseded_at') is distinct from (to_jsonb(old) - 'status' - 'superseded_at') or old.status = 'superseded' then
    raise exception 'Condição contratada não pode ser alterada. Registre uma nova versão.' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists subscription_terms_immutable on public.subscription_terms;
create trigger subscription_terms_immutable before update on public.subscription_terms for each row execute function public.subscription_terms_immutable();

alter table public.subscription_terms enable row level security;
revoke all on public.subscription_terms from public, anon, authenticated;
grant select on public.subscription_terms to authenticated;
grant all on public.subscription_terms to service_role;
drop policy if exists subscription_terms_read on public.subscription_terms;
create policy subscription_terms_read on public.subscription_terms for select to authenticated
  using (organization_id = (select public.current_org_id()) or (select public.is_platform_admin()));

-- Oferta vigente quando a locadora se cadastrou (teste iniciado durante a promoção).
alter table public.subscriptions add column if not exists signup_offer jsonb;
create or replace function public.subscription_signup_offer() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.signup_offer is null then
    new.signup_offer := jsonb_build_object('at', now(), 'derived', false, 'plans', (
      select coalesce(jsonb_object_agg(p.id, jsonb_build_object('price', p.price_cents, 'promo', p.promo_price_cents, 'ends', p.promo_ends_at, 'guarantee', p.promo_guarantee)), '{}'::jsonb)
        from public.plans p where p.promo_active and p.promo_price_cents < p.price_cents and (p.promo_ends_at is null or p.promo_ends_at > now())));
  end if;
  return new;
end $$;
revoke all on function public.subscription_signup_offer() from public, anon, authenticated;
drop trigger if exists subscription_signup_offer on public.subscriptions;
create trigger subscription_signup_offer before insert on public.subscriptions for each row execute function public.subscription_signup_offer();

-- Quem já existe: a oferta é derivada da data de cadastro e marcada como tal.
update public.subscriptions s set signup_offer = jsonb_build_object('at', o.created_at, 'derived', true, 'plans', (
    select coalesce(jsonb_object_agg(p.id, jsonb_build_object('price', p.price_cents, 'promo', p.promo_price_cents, 'ends', p.promo_ends_at, 'guarantee', p.promo_guarantee)), '{}'::jsonb)
      from public.plans p where p.promo_active and p.promo_price_cents < p.price_cents and (p.promo_ends_at is null or p.promo_ends_at > o.created_at)))
  from public.organizations o where o.id = s.organization_id and s.signup_offer is null;

-- Retrato da fatura e ciclo que ela paga. Nulos em faturas antigas.
alter table public.platform_invoices
  add column if not exists cycle_key      text,
  add column if not exists price_snapshot jsonb,
  add column if not exists terms_id       uuid references public.subscription_terms(id) on delete set null,
  add column if not exists applied        boolean,
  add column if not exists exception      text check (exception is null or exception in ('cycle_already_paid'));
grant select (cycle_key, price_snapshot, applied, exception) on public.platform_invoices to authenticated;
-- Duas abas ou dois meios: um único pagamento em aberto por ciclo.
create unique index if not exists platform_invoices_one_open_cycle on public.platform_invoices (organization_id, cycle_key) where status = 'pending' and cycle_key is not null;
create unique index if not exists platform_invoices_one_applied_cycle on public.platform_invoices (organization_id, cycle_key) where applied and cycle_key is not null;

create or replace function public.platform_invoice_snapshot_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (old.price_snapshot is not null and new.price_snapshot is distinct from old.price_snapshot)
     or (old.price_snapshot is not null and (new.amount_cents, new.plan_id, new.organization_id) is distinct from (old.amount_cents, old.plan_id, old.organization_id)) then
    raise exception 'O retrato da fatura não pode ser alterado.' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists platform_invoice_snapshot_guard on public.platform_invoices;
create trigger platform_invoice_snapshot_guard before update on public.platform_invoices for each row execute function public.platform_invoice_snapshot_guard();

-- Ciclo corrente da assinatura: o fim do período já pago. Paga uma vez, muda; por isso identifica o ciclo.
create or replace function public.subscription_cycle_key(p_org uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select to_char(s.current_period_end at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') from public.subscriptions s where s.organization_id = p_org), 'start');
$$;
revoke all on function public.subscription_cycle_key(uuid) from public, anon, authenticated;
grant execute on function public.subscription_cycle_key(uuid) to service_role;

-- Baixa atômica. A mesma fatura, ou outra do mesmo ciclo, não estende de novo.
-- Pagamento de fatura já substituída não se perde: fica paga, marcada como exceção para conciliar.
create or replace function public.platform_invoice_paid(p_id uuid) returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare
  inv public.platform_invoices;
  sub public.subscriptions;
  cur public.subscription_terms;
  v_end timestamptz;
  v_snap jsonb;
  v_plan public.plans;
begin
  -- Uma baixa por locadora de cada vez, sempre começando pela locadora: duas faturas do mesmo ciclo pagas juntas não se bloqueiam.
  perform 1 from public.organizations o where o.id = (select i.organization_id from public.platform_invoices i where i.id = p_id) for no key update;
  select * into inv from public.platform_invoices where id = p_id for update;
  if not found or inv.status = 'paid' then return null; end if;
  select * into sub from public.subscriptions where organization_id = inv.organization_id for update;

  if inv.cycle_key is not null and exists (
    select 1 from public.platform_invoices x where x.organization_id = inv.organization_id and x.cycle_key = inv.cycle_key and x.applied and x.id <> inv.id
  ) then
    update public.platform_invoices set status = 'paid', paid_at = now(), applied = false, exception = 'cycle_already_paid' where id = p_id;
    return null;
  end if;

  v_end := greatest(coalesce(sub.current_period_end, now()), now()) + interval '30 days';
  update public.platform_invoices set status = 'paid', paid_at = now(), applied = true, period_end = v_end where id = p_id;
  -- Outra tentativa aberta do mesmo ciclo deixa de ser oferecida.
  update public.platform_invoices set status = 'cancelled', last_error = 'Ciclo pago por outra fatura.'
   where organization_id = inv.organization_id and cycle_key = inv.cycle_key and status = 'pending' and id <> p_id;

  insert into public.subscriptions (organization_id, plan_id, current_period_end, provider, updated_at)
  values (inv.organization_id, inv.plan_id, v_end, inv.provider, now())
  on conflict (organization_id) do update set plan_id = excluded.plan_id, current_period_end = excluded.current_period_end,
    provider = excluded.provider, updated_at = now();

  -- Termos: nascem no primeiro pagamento aceito e só mudam quando muda o plano ou o preço.
  select * into cur from public.subscription_terms where organization_id = inv.organization_id and status = 'active';
  if cur.id is null or cur.plan_id <> inv.plan_id or cur.price_cents <> inv.amount_cents then
    select * into v_plan from public.plans where id = inv.plan_id;
    v_snap := coalesce(inv.price_snapshot, jsonb_build_object(
      'kind', case when v_plan.price_cents is not null and inv.amount_cents < v_plan.price_cents then 'promo' else 'list' end,
      'guarantee', case when v_plan.price_cents is not null and inv.amount_cents < v_plan.price_cents then v_plan.promo_guarantee else 'none' end,
      'listCents', v_plan.price_cents));
    if cur.id is not null then update public.subscription_terms set status = 'superseded', superseded_at = now() where id = cur.id; end if;
    insert into public.subscription_terms (organization_id, version, plan_id, price_cents, list_price_cents, kind, guarantee, accepted_at, accepted_by, source, evidence)
    values (inv.organization_id, coalesce((select max(version) from public.subscription_terms where organization_id = inv.organization_id), 0) + 1,
      inv.plan_id, inv.amount_cents, (v_snap->>'listCents')::int, coalesce(v_snap->>'kind', 'list'), coalesce(v_snap->>'guarantee', 'none'),
      inv.created_at, inv.created_by, 'checkout', jsonb_build_object('invoiceId', inv.id, 'snapshot', v_snap))
    returning * into cur;
  end if;
  update public.platform_invoices set terms_id = cur.id where id = p_id;
  update public.organizations set status = 'active', updated_at = now() where id = inv.organization_id and status <> 'cancelled';
  return v_end;
end $$;
revoke all on function public.platform_invoice_paid(uuid) from public, anon, authenticated;
grant execute on function public.platform_invoice_paid(uuid) to service_role;

-- Quem já pagou: termos a partir da última fatura paga do plano atual. Valor que não casa com nenhuma regra vai para revisão.
insert into public.subscription_terms (organization_id, version, plan_id, price_cents, list_price_cents, kind, guarantee, accepted_at, accepted_by, source, evidence)
select s.organization_id, 1, i.plan_id, i.amount_cents, p.price_cents,
  case when i.amount_cents = p.price_cents then 'list' when i.amount_cents = p.promo_price_cents then 'promo' else 'custom' end,
  case when i.amount_cents = p.price_cents then 'none' when i.amount_cents = p.promo_price_cents then p.promo_guarantee else 'review' end,
  f.first_at, i.created_by, 'backfill', jsonb_build_object('invoiceId', i.id, 'paidInvoices', f.n)
from public.subscriptions s
join lateral (select * from public.platform_invoices x where x.organization_id = s.organization_id and x.plan_id = s.plan_id and x.status = 'paid' order by x.paid_at desc nulls last limit 1) i on true
join lateral (select min(x.created_at) first_at, count(*) n from public.platform_invoices x where x.organization_id = s.organization_id and x.plan_id = s.plan_id and x.status = 'paid' and x.amount_cents = i.amount_cents) f on true
join public.plans p on p.id = i.plan_id
where not exists (select 1 from public.subscription_terms t where t.organization_id = s.organization_id);

-- Preço em revisão não suspende ninguém: a dúvida é da plataforma, não da locadora.
create or replace function public.subscription_price_in_review(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select 1 from public.subscription_terms t where t.organization_id = p_org)
     and exists (
       select 1 from public.subscriptions s, lateral jsonb_each(coalesce(s.signup_offer->'plans', '{}'::jsonb)) o
        where s.organization_id = p_org and o.value->>'guarantee' in ('while_active', 'review') and (o.value->>'ends')::timestamptz <= now());
$$;
revoke all on function public.subscription_price_in_review(uuid) from public, anon, authenticated;
grant execute on function public.subscription_price_in_review(uuid) to service_role;

create or replace function public.expire_trials() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare a int; b int; g int; d uuid;
begin
  select grace_days, default_organization_id into g, d from public.platform_config where id = 1;
  update public.organizations o set status = 'past_due', updated_at = now()
    from public.subscriptions s
   where s.organization_id = o.id and o.id is distinct from d
     and ((o.status = 'trial' and s.trial_ends_at < now() and (s.current_period_end is null or s.current_period_end < now()))
       or (o.status = 'active' and s.current_period_end is not null and s.current_period_end < now()));
  get diagnostics a = row_count;
  update public.organizations o set status = 'suspended', updated_at = now()
    from public.subscriptions s
   where s.organization_id = o.id and o.status = 'past_due' and o.id is distinct from d
     and coalesce(s.current_period_end, s.trial_ends_at) < now() - make_interval(days => coalesce(g, 7))
     and not public.subscription_price_in_review(o.id);
  get diagnostics b = row_count;
  return jsonb_build_object('past_due', a, 'suspended', b);
end $$;
revoke all on function public.expire_trials() from public, anon, authenticated;
grant execute on function public.expire_trials() to service_role;

-- Decisão do Super Admin sobre um caso em revisão (ou condição negociada): nova versão, com motivo.
create or replace function public.decide_subscription_terms(p_org uuid, p_actor uuid, p_plan text, p_price int, p_guarantee text, p_reason text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_list int;
begin
  if not exists (select 1 from public.platform_admins where user_id = p_actor) then raise exception 'Acesso restrito ao Super Admin.' using errcode = '42501'; end if;
  if p_guarantee not in ('none', 'while_active') then raise exception 'Informe se o preço é mantido ou não.' using errcode = '22023'; end if;
  if length(trim(coalesce(p_reason, ''))) < 10 then raise exception 'Explique a decisão (mínimo de 10 caracteres).' using errcode = '22023'; end if;
  select price_cents into v_list from public.plans where id = p_plan and price_cents is not null;
  if not found or p_price is null or p_price < 100 then raise exception 'Plano ou preço inválido.' using errcode = '22023'; end if;
  perform 1 from public.subscriptions where organization_id = p_org for update;
  if not found then raise exception 'Locadora sem assinatura.' using errcode = 'P0002'; end if;
  update public.subscription_terms set status = 'superseded', superseded_at = now() where organization_id = p_org and status = 'active';
  insert into public.subscription_terms (organization_id, version, plan_id, price_cents, list_price_cents, kind, guarantee, accepted_at, accepted_by, source, evidence)
  values (p_org, coalesce((select max(version) from public.subscription_terms where organization_id = p_org), 0) + 1, p_plan, p_price, v_list,
    case when p_price = v_list then 'list' when p_price < v_list then 'promo' else 'custom' end, p_guarantee, now(), p_actor, 'decision', jsonb_build_object('reason', trim(p_reason)))
  returning id into v_id;
  insert into public.platform_audit (actor_id, action, organization_id, details) values (p_actor, 'subscription_terms_decided', p_org, jsonb_build_object('termsId', v_id, 'plan', p_plan, 'price', p_price, 'guarantee', p_guarantee, 'reason', trim(p_reason)));
  return v_id;
end $$;
revoke all on function public.decide_subscription_terms(uuid, uuid, text, int, text, text) from public, anon, authenticated;
grant execute on function public.decide_subscription_terms(uuid, uuid, text, int, text, text) to service_role;

commit;

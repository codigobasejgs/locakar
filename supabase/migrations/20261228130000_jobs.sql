-- Item 05: fila durável dos envios automáticos, com divisão justa entre locadoras e retomada.
-- Aditiva. Reversão: publicar a versão anterior do app (o agendador antigo ignora a fila) e, se quiser, apagar as tabelas.
--
-- Estados: pending → running → done | failed | uncertain | cancelled
--  failed    = esgotou as tentativas; precisa de alguém.
--  uncertain = o envio começou e não se sabe se chegou. Nunca é repetido sozinho.

create table if not exists public.jobs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete cascade,
  kind text not null check (kind ~ '^[a-z][a-z0-9_.]{2,39}$'),
  -- O mesmo trabalho nunca entra duas vezes (duas execuções do agendador, clique repetido).
  dedupe_key text not null check (length(dedupe_key) between 3 and 200),
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'running', 'done', 'failed', 'uncertain', 'cancelled')),
  attempts integer not null default 0,
  max_attempts integer not null default 4 check (max_attempts between 1 and 20),
  run_at timestamptz not null default now(),
  worker uuid,
  locked_until timestamptz,
  -- Marcado imediatamente antes de chamar o provedor: se o processo cair depois disso, o resultado é incerto.
  effect_started_at timestamptz,
  last_error text,
  result jsonb,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create unique index if not exists jobs_dedupe_idx on public.jobs (coalesce(organization_id, '00000000-0000-0000-0000-000000000000'::uuid), dedupe_key);
create index if not exists jobs_due_idx on public.jobs (run_at) where status = 'pending';
create index if not exists jobs_running_idx on public.jobs (locked_until) where status = 'running';
create index if not exists jobs_org_idx on public.jobs (organization_id, status, created_at desc);

-- Vez de cada locadora: quem foi atendida há mais tempo passa na frente.
create table if not exists public.job_lanes (
  lane uuid primary key,
  last_claimed_at timestamptz not null default now()
);

alter table public.jobs enable row level security;
alter table public.job_lanes enable row level security;
revoke all on public.jobs, public.job_lanes from public, anon, authenticated;
grant all on public.jobs, public.job_lanes to service_role;
grant select (id, organization_id, kind, status, attempts, max_attempts, run_at, last_error, created_at, finished_at) on public.jobs to authenticated;
drop policy if exists jobs_read on public.jobs;
create policy jobs_read on public.jobs for select to authenticated using (organization_id = public.current_org_id() and public.can_write());

create or replace function public.enqueue_job(p_org uuid, p_kind text, p_key text, p_payload jsonb default '{}'::jsonb, p_run_at timestamptz default null, p_max integer default 4)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid;
begin
  insert into public.jobs (organization_id, kind, dedupe_key, payload, run_at, max_attempts)
  values (p_org, p_kind, p_key, coalesce(p_payload, '{}'::jsonb), coalesce(p_run_at, now()), p_max)
  on conflict do nothing returning id into v;
  return v; -- null = já existia
end $$;

/** Reserva até p_limit trabalhos, um por locadora antes de repetir alguma. p_now só para teste com relógio controlado. */
create or replace function public.claim_jobs(p_worker uuid, p_limit integer default 4, p_lease_seconds integer default 120, p_kinds text[] default null, p_now timestamptz default null)
returns setof public.jobs language plpgsql security definer set search_path = '' as $$
declare t timestamptz := coalesce(p_now, now()); j public.jobs;
begin
  -- Processo que caiu: sem envio iniciado volta para a fila; com envio iniciado fica incerto.
  update public.jobs q set
    status = case when q.effect_started_at is not null then 'uncertain' when q.attempts >= q.max_attempts then 'failed' else 'pending' end,
    last_error = case when q.effect_started_at is not null then 'O envio começou e o resultado não foi confirmado.' else 'Execução interrompida.' end,
    run_at = t, worker = null, locked_until = null,
    finished_at = case when q.effect_started_at is not null or q.attempts >= q.max_attempts then t end
  where q.id in (select x.id from public.jobs x where x.status = 'running' and x.locked_until < t for update skip locked);

  for j in
    with ranked as (
      select q.id, q.run_at, coalesce(q.organization_id, '00000000-0000-0000-0000-000000000000'::uuid) as lane,
             row_number() over (partition by q.organization_id order by q.run_at, q.created_at, q.id) as turn
      from public.jobs q
      where q.status = 'pending' and q.run_at <= t and (p_kinds is null or q.kind = any (p_kinds))
    ), pick as (
      select r.id, r.turn, l.last_claimed_at, r.run_at from ranked r left join public.job_lanes l on l.lane = r.lane
      where r.turn <= greatest(p_limit, 1)
      order by r.turn, l.last_claimed_at nulls first, r.run_at limit greatest(p_limit, 1) * 8
    )
    select q.* from public.jobs q join pick on pick.id = q.id
    where q.status = 'pending'
    order by pick.turn, pick.last_claimed_at nulls first, pick.run_at
    limit greatest(p_limit, 1) for update of q skip locked
  loop
    update public.jobs set status = 'running', worker = p_worker, attempts = attempts + 1, effect_started_at = null,
      locked_until = t + make_interval(secs => p_lease_seconds) where id = j.id returning * into j;
    insert into public.job_lanes (lane, last_claimed_at) values (coalesce(j.organization_id, '00000000-0000-0000-0000-000000000000'::uuid), clock_timestamp())
      on conflict (lane) do update set last_claimed_at = excluded.last_claimed_at;
    return next j;
  end loop;
end $$;

/** Chamado logo antes do provedor. false = outro processo assumiu: não envie. */
create or replace function public.job_effect_started(p_id uuid, p_worker uuid) returns boolean
language sql security definer set search_path = '' as $$
  with u as (update public.jobs set effect_started_at = now() where id = p_id and worker = p_worker and status = 'running' returning 1)
  select exists (select 1 from u);
$$;

/** Encerra a tentativa. p_outcome: done | retry | failed | uncertain. */
create or replace function public.finish_job(p_id uuid, p_worker uuid, p_outcome text, p_error text default null, p_result jsonb default null, p_now timestamptz default null)
returns text language plpgsql security definer set search_path = '' as $$
declare j public.jobs; t timestamptz := coalesce(p_now, now()); s text;
begin
  select * into j from public.jobs where id = p_id and worker = p_worker and status = 'running' for update;
  if not found then return null; end if;
  s := case when p_outcome = 'done' then 'done' when p_outcome = 'uncertain' then 'uncertain'
            when p_outcome = 'retry' and j.attempts < j.max_attempts then 'pending' else 'failed' end;
  update public.jobs set status = s, last_error = left(p_error, 500), result = p_result, worker = null, locked_until = null,
    -- Espera progressiva: 5, 20, 80, 320 minutos.
    run_at = case when s = 'pending' then t + make_interval(mins => (5 * power(4, j.attempts - 1))::integer) else run_at end,
    -- Texto do aviso não precisa ficar guardado depois de entregue.
    payload = case when s = 'done' then '{}'::jsonb else payload end,
    finished_at = case when s = 'pending' then null else t end
  where id = p_id;
  return s;
end $$;

/** Situação da fila da locadora atual: atraso mais antigo, falhas e próxima tentativa. */
create or replace function public.jobs_overview() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'pending', count(*) filter (where status = 'pending' and run_at <= now()),
    'scheduled', count(*) filter (where status = 'pending' and run_at > now()),
    'running', count(*) filter (where status = 'running'),
    'failed', count(*) filter (where status = 'failed'),
    'uncertain', count(*) filter (where status = 'uncertain'),
    'doneToday', count(*) filter (where status = 'done' and finished_at >= public.sp_today()),
    'oldestDue', min(run_at) filter (where status = 'pending' and run_at <= now()),
    'nextRetry', min(run_at) filter (where status = 'pending' and run_at > now()),
    'lastDone', max(finished_at) filter (where status = 'done'))
  from public.jobs where organization_id = public.current_org_id() and public.can_write();
$$;

/** Tentar de novo ou descartar. Envio incerto exige confirmação de que pode chegar repetido. */
create or replace function public.resolve_job(p_id uuid, p_action text, p_confirm boolean default false) returns text
language plpgsql security definer set search_path = '' as $$
declare j public.jobs;
begin
  if not public.can_write() then raise exception 'Seu perfil não permite esta ação.' using errcode = '42501'; end if;
  select * into j from public.jobs where id = p_id and organization_id = public.current_org_id() for update;
  if not found then raise exception 'Envio não encontrado.' using errcode = 'P0002'; end if;
  if j.status not in ('failed', 'uncertain') then raise exception 'Este envio não está aguardando decisão.' using errcode = 'P0001'; end if;
  if p_action = 'cancel' then
    update public.jobs set status = 'cancelled', payload = '{}'::jsonb, finished_at = now() where id = p_id;
  elsif p_action = 'retry' then
    if j.status = 'uncertain' and not p_confirm then
      raise exception 'O aviso pode já ter chegado. Confirme para enviar de novo.' using errcode = 'P0001';
    end if;
    update public.jobs set status = 'pending', attempts = 0, run_at = now(), effect_started_at = null, finished_at = null where id = p_id;
  else raise exception 'Ação inválida.' using errcode = 'P0001';
  end if;
  insert into public.audit_log (organization_id, actor_type, actor_id, action, entity, entity_id, details)
  values (j.organization_id, 'staff', (select auth.uid())::text, 'job_' || p_action, 'jobs', p_id::text, jsonb_build_object('kind', j.kind, 'previous', j.status));
  return p_action;
end $$;

/** Visão da plataforma: locadoras com atraso ou falha. */
create or replace function public.platform_jobs_overview() returns table (organization_id uuid, name text, pending bigint, failed bigint, uncertain bigint, oldest_due timestamptz, last_done timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_platform_admin() then raise exception 'Acesso restrito.' using errcode = '42501'; end if;
  return query
    select j.organization_id, coalesce(o.name, 'Plataforma'), count(*) filter (where j.status = 'pending' and j.run_at <= now()),
      count(*) filter (where j.status = 'failed'), count(*) filter (where j.status = 'uncertain'),
      min(j.run_at) filter (where j.status = 'pending' and j.run_at <= now()), max(j.finished_at) filter (where j.status = 'done')
    from public.jobs j left join public.organizations o on o.id = j.organization_id
    group by 1, 2 order by 6 nulls last, 4 desc;
end $$;

create or replace function public.prune_jobs() returns integer language sql security definer set search_path = '' as $$
  with d as (delete from public.jobs where (status in ('done', 'cancelled') and finished_at < now() - interval '45 days') or (status in ('failed', 'uncertain') and finished_at < now() - interval '180 days') returning 1)
  select count(*)::integer from d;
$$;

revoke all on function public.enqueue_job(uuid, text, text, jsonb, timestamptz, integer), public.claim_jobs(uuid, integer, integer, text[], timestamptz),
  public.job_effect_started(uuid, uuid), public.finish_job(uuid, uuid, text, text, jsonb, timestamptz), public.prune_jobs() from public, anon, authenticated;
grant execute on function public.enqueue_job(uuid, text, text, jsonb, timestamptz, integer), public.claim_jobs(uuid, integer, integer, text[], timestamptz),
  public.job_effect_started(uuid, uuid), public.finish_job(uuid, uuid, text, text, jsonb, timestamptz), public.prune_jobs() to service_role;
revoke all on function public.jobs_overview(), public.resolve_job(uuid, text, boolean), public.platform_jobs_overview() from public, anon;
grant execute on function public.jobs_overview(), public.resolve_job(uuid, text, boolean), public.platform_jobs_overview() to authenticated;

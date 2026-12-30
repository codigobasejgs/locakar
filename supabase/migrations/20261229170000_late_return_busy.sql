-- Devolução vencida (itens 08, 09 e 11): o carro atrasado aparecia livre a partir de "agora" e podia ser prometido para dali a uma hora.
-- Passa a ocupar as próximas 24 horas até a devolução ser registrada. Compromissos já marcados não mudam: continuam na lista de risco.
-- Voltar: reaplicar vehicle_occupancy de 20261228140000_modules_core.sql. Nenhum dado muda.
begin;

create or replace function public.vehicle_occupancy(p_org uuid, p_from timestamptz, p_to timestamptz, p_vehicle text default null)
returns table (vehicle_id text, kind text, ref_id text, start_at timestamptz, end_at timestamptz, busy_until timestamptz, client_id text, unit_id uuid, note text)
language sql stable security definer set search_path = '' as $$
  with base as (
    select r.vehicle_id, 'rental'::text kind, r.id ref_id, public.local_at(r.start_date, r.start_time, public.unit_tz(p_org, r.unit_id), false) start_at,
           -- Atrasado continua com o cliente e ninguém sabe quando volta: ocupa as próximas 24 horas, até a devolução ser registrada.
           case when r.end_date is null then 'infinity'::timestamptz
                when r.status in ('active', 'late') and public.local_at(r.end_date, r.end_time, public.unit_tz(p_org, coalesce(r.return_unit_id, r.unit_id)), true) < now() then now() + interval '24 hours'
                else public.local_at(r.end_date, r.end_time, public.unit_tz(p_org, coalesce(r.return_unit_id, r.unit_id)), true) end end_at,
           coalesce(r.prep_minutes, u.prep_minutes, public.org_module_setting(p_org, 'scheduling', 'prepMinutes', '0')::int) prep, r.client_id, r.unit_id, null::text note
      from public.rentals r left join public.units u on u.id = coalesce(r.return_unit_id, r.unit_id)
     where r.organization_id = p_org and r.status in ('active', 'late', 'pending') and (p_vehicle is null or r.vehicle_id = p_vehicle)
    union all
    select r.vehicle_id, 'reservation', r.id, public.local_at(r.start_date, r.start_time, public.unit_tz(p_org, r.unit_id), false), public.local_at(r.end_date, r.end_time, public.unit_tz(p_org, coalesce(r.return_unit_id, r.unit_id)), true),
           coalesce(r.prep_minutes, u.prep_minutes, public.org_module_setting(p_org, 'scheduling', 'prepMinutes', '0')::int), r.client_id, r.unit_id, null
      from public.reservations r left join public.units u on u.id = coalesce(r.return_unit_id, r.unit_id)
     where r.organization_id = p_org and r.status in ('pending', 'confirmed') and (p_vehicle is null or r.vehicle_id = p_vehicle)
    union all
    select m.vehicle_id, 'maintenance', m.id, m.block_from, coalesce(m.block_to, m.block_from + interval '1 day'), 0, null, null, m.description
      from public.maintenance m where m.organization_id = p_org and m.block_status = 'approved' and m.block_from is not null and m.status <> 'done' and (p_vehicle is null or m.vehicle_id = p_vehicle)
    union all
    select t.vehicle_id, 'transfer', t.id::text, coalesce(t.left_at, t.leave_at), case when t.status = 'in_transit' then greatest(t.arrive_at, now()) else t.arrive_at end, 0, null, t.to_unit, t.note
      from public.vehicle_transfers t where t.organization_id = p_org and t.status in ('scheduled', 'in_transit') and (p_vehicle is null or t.vehicle_id = p_vehicle)
    union all
    select h.vehicle_id, 'hold', h.id::text, h.start_at, h.end_at, h.prep_minutes, null, null, null
      from public.vehicle_holds h where h.organization_id = p_org and h.status = 'active' and h.expires_at > now() and (p_vehicle is null or h.vehicle_id = p_vehicle)
  )
  select b.vehicle_id, b.kind, b.ref_id, b.start_at, b.end_at, case when b.end_at = 'infinity' then b.end_at else b.end_at + make_interval(mins => b.prep) end, b.client_id, b.unit_id, b.note
  from base b where b.start_at < p_to and (b.end_at = 'infinity' or b.end_at + make_interval(mins => b.prep) > p_from);
$$;

commit;

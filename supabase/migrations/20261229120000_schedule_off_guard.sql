-- Agenda por horário desligada (ou site na versão anterior): reservas por hora já feitas continuam ocupando a vaga (itens 09 e 10).
-- Sem isto, a regra por dia inteiro ignora as reservas por hora e aceita outra no mesmo dia. Aditiva.
-- Depende de 20261228140000_modules_core. Reversão: drop trigger zy_schedule_off_guard on public.reservations; drop function schedule_off_guard().
begin;

create or replace function public.schedule_off_guard() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_hourly boolean := tg_op = 'UPDATE' and old.hourly; c record;
begin
  if public.org_module_on(new.organization_id, 'scheduling') or new.status not in ('pending', 'confirmed') then return new; end if;
  if tg_op = 'UPDATE' and old.status in ('pending', 'confirmed')
     and (new.vehicle_id, new.start_date, new.end_date) is not distinct from (old.vehicle_id, old.start_date, old.end_date)
     and (new.start_time, new.end_time) is not distinct from (old.start_time, old.end_time) then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended('agenda:' || new.vehicle_id, 0));
  select r.start_date, r.end_date, r.start_time, r.end_time into c from public.reservations r
   where r.vehicle_id = new.vehicle_id and r.id <> new.id and r.status in ('pending', 'confirmed') and (r.hourly or v_hourly)
     and daterange(r.start_date, r.end_date, '[]') && daterange(new.start_date, new.end_date, '[]')
     -- Duas reservas por hora no mesmo dia só colidem se os horários se cruzam.
     and (not (r.hourly and v_hourly) or (r.start_date + coalesce(r.start_time, '00:00')::time < new.end_date + coalesce(new.end_time, '23:59')::time
                                      and new.start_date + coalesce(new.start_time, '00:00')::time < r.end_date + coalesce(r.end_time, '23:59')::time))
   order by r.start_date limit 1;
  if found then
    raise exception 'Este veículo já tem reserva de % a %. Escolha outro período ou outro carro.', to_char(c.start_date, 'DD/MM') || coalesce(' ' || c.start_time, ''), to_char(c.end_date, 'DD/MM') || coalesce(' ' || c.end_time, '') using errcode = '23P01';
  end if;
  return new;
end $$;
revoke all on function public.schedule_off_guard() from public, anon, authenticated;
drop trigger if exists zy_schedule_off_guard on public.reservations;
create trigger zy_schedule_off_guard before insert or update on public.reservations for each row execute function public.schedule_off_guard();

commit;

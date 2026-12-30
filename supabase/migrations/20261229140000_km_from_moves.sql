-- Quilometragem anotada em troca, transferência e locação chega ao cadastro e ao histórico (itens 11, 16 e 26).
-- Antes: a troca só corrigia o carro devolvido se ele ainda estivesse "alugado", e ele já tinha sido liberado; a transferência não corrigia nada.
-- Sem os recursos opcionais ligados nada muda: troca e transferência só existem com eles, e o histórico só grava com Manutenção preditiva.
-- Voltar: drop trigger km_from_change on public.rental_changes; drop trigger km_from_transfer on public.vehicle_transfers; drop trigger km_from_rental on public.rentals;
--         drop function public.km_from_move(), public.km_from_rental(), public.note_km(uuid, text, integer, timestamptz, text, text);

begin;

/** Anota uma leitura. O cadastro nunca anda para trás; leitura estranha vai para conferência pela regra que já existe. */
create or replace function public.note_km(p_org uuid, p_vehicle text, p_km integer, p_at timestamptz, p_source text, p_ref text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_km is null or p_km < 0 or p_vehicle is null then return; end if;
  if public.org_module_on(p_org, 'predictive_maintenance') then perform public.add_odometer(p_org, p_vehicle, p_km, least(p_at, now()), p_source, p_ref);
  elsif p_source = 'swap' then update public.vehicles set odometer = p_km where id = p_vehicle and organization_id = p_org and coalesce(odometer, 0) < p_km; end if;
end $$;

create or replace function public.km_from_move() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'rental_changes' then
    if new.status = 'applied' and old.status is distinct from 'applied' then
      perform public.note_km(new.organization_id, new.from_vehicle, new.km_in, now(), 'swap', new.id || ':in');
      perform public.note_km(new.organization_id, new.to_vehicle, new.km_out, now(), 'swap', new.id || ':out');
    end if;
  else
    if new.km_out is distinct from old.km_out then perform public.note_km(new.organization_id, new.vehicle_id, new.km_out, now(), 'swap', new.id || ':out'); end if;
    if new.km_in is distinct from old.km_in then perform public.note_km(new.organization_id, new.vehicle_id, new.km_in, now(), 'swap', new.id || ':in'); end if;
  end if;
  return null;
end $$;
drop trigger if exists km_from_change on public.rental_changes;
create trigger km_from_change after update on public.rental_changes for each row execute function public.km_from_move();
drop trigger if exists km_from_transfer on public.vehicle_transfers;
create trigger km_from_transfer after update on public.vehicle_transfers for each row execute function public.km_from_move();

/** Entrega e devolução da locação (vistoria ou cadastro). Falha aqui nunca impede salvar a locação. */
create or replace function public.km_from_rental() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not public.org_module_on(new.organization_id, 'predictive_maintenance') then return null; end if;
  if tg_op = 'INSERT' then
    -- Locação antiga importada entra com a data dela, não com a de hoje.
    perform public.note_km(new.organization_id, new.vehicle_id, new.km_start, public.local_at(new.start_date, new.start_time, public.unit_tz(new.organization_id, new.unit_id), false), 'rental', new.id || ':start:' || new.km_start);
    perform public.note_km(new.organization_id, new.vehicle_id, new.km_end, public.local_at(coalesce(new.end_date, new.start_date), new.end_time, public.unit_tz(new.organization_id, new.unit_id), true), 'rental', new.id || ':end:' || new.km_end);
  else
    if new.km_start is distinct from old.km_start then perform public.note_km(new.organization_id, new.vehicle_id, new.km_start, now(), 'rental', new.id || ':start:' || new.km_start); end if;
    if new.km_end is distinct from old.km_end then perform public.note_km(new.organization_id, new.vehicle_id, new.km_end, now(), 'rental', new.id || ':end:' || new.km_end); end if;
  end if;
  return null;
exception when others then raise warning 'quilometragem da locação % não anotada: %', new.id, sqlerrm; return null;
end $$;
drop trigger if exists km_from_rental on public.rentals;
create trigger km_from_rental after insert or update of km_start, km_end on public.rentals for each row execute function public.km_from_rental();

revoke all on function public.note_km(uuid, text, integer, timestamptz, text, text), public.km_from_move(), public.km_from_rental() from public, anon, authenticated;

commit;

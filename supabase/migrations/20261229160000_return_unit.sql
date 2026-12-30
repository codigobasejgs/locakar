-- Devolução em outra unidade (item 26): ao encerrar a locação, o carro passa a pertencer à unidade em que foi devolvido.
-- Antes só a transferência mudava a unidade: carro devolvido em outra loja continuava aparecendo disponível na loja de origem.
-- Só age com Unidades ligada e unidade de devolução informada. Voltar: drop trigger unit_from_return on public.rentals; drop function public.unit_from_return();
begin;

create or replace function public.unit_from_return() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'finished' and old.status in ('active', 'late') and new.return_unit_id is not null and public.org_module_on(new.organization_id, 'branches') then
    -- Unidade de outra locadora nunca entra.
    update public.vehicles v set unit_id = new.return_unit_id where v.id = new.vehicle_id and v.organization_id = new.organization_id
      and exists (select 1 from public.units u where u.id = new.return_unit_id and u.organization_id = new.organization_id);
  end if;
  return null;
end $$;
drop trigger if exists unit_from_return on public.rentals;
create trigger unit_from_return after update of status on public.rentals for each row execute function public.unit_from_return();
revoke all on function public.unit_from_return() from public, anon, authenticated;

commit;

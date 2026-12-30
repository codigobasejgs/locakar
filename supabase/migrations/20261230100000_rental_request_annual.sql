-- O aplicativo oferece o plano anual, mas o banco publicado ainda recusa: a restrição foi criada antes de "annual"
-- entrar em 20261004000000. Só amplia a lista aceita; nenhuma linha muda. Repetir não tem efeito.
alter table public.rental_requests drop constraint if exists rental_requests_plan_type_check;
alter table public.rental_requests add constraint rental_requests_plan_type_check
  check (plan_type in ('daily', 'weekly', 'biweekly', 'monthly', 'annual'));

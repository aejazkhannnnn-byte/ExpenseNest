-- Additive concurrency and realtime support for the existing user_data snapshot.
-- Existing data and owner-only RLS policies are preserved.
begin;

alter table public.user_data
  add column if not exists revision bigint not null default 1;

alter table public.user_data enable row level security;
revoke all on table public.user_data from anon, authenticated;
grant select, insert, update on table public.user_data to authenticated;

drop policy if exists user_data_manage_own on public.user_data;
create policy user_data_manage_own
  on public.user_data as permissive for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists user_data_owner_only on public.user_data;
create policy user_data_owner_only
  on public.user_data as restrictive for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

do $migration$
begin
  if not exists (
    select 1
    from pg_constraint
    where conrelid = 'public.user_data'::regclass
      and conname = 'user_data_revision_positive'
  ) then
    alter table public.user_data
      add constraint user_data_revision_positive check (revision > 0);
  end if;
end;
$migration$;

create or replace function public.ensure_user_data_revision()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  -- Also version writes from an older open browser tab during a staggered deploy.
  if new.revision <= old.revision then
    new.revision := old.revision + 1;
  end if;
  return new;
end;
$function$;

revoke all on function public.ensure_user_data_revision() from public, anon, authenticated;
drop trigger if exists user_data_ensure_revision on public.user_data;
create trigger user_data_ensure_revision
  before update on public.user_data
  for each row execute function public.ensure_user_data_revision();

create or replace function public.save_user_data_snapshot(
  _data jsonb,
  _expected_revision bigint
)
returns table (
  revision bigint,
  data jsonb,
  updated_at timestamptz,
  conflict boolean
)
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  current_user_id uuid := auth.uid();
  saved_revision bigint;
  saved_data jsonb;
  saved_at timestamptz;
begin
  if current_user_id is null then
    raise exception 'Sign in to sync your ExpenseNest data.' using errcode = '42501';
  end if;

  if _expected_revision is null or _expected_revision < 0 then
    raise exception 'A valid cloud revision is required.' using errcode = '22023';
  end if;

  if _data is null or pg_catalog.jsonb_typeof(_data) <> 'object' then
    raise exception 'ExpenseNest sync data must be a JSON object.' using errcode = '22023';
  end if;

  if _expected_revision = 0 then
    insert into public.user_data (user_id, data, updated_at, revision)
    values (current_user_id, _data, pg_catalog.clock_timestamp(), 1)
    on conflict (user_id) do nothing
    returning public.user_data.revision, public.user_data.data, public.user_data.updated_at
      into saved_revision, saved_data, saved_at;

    if found then
      return query select saved_revision, saved_data, saved_at, false;
      return;
    end if;
  end if;

  select row_data.revision, row_data.data, row_data.updated_at
  into saved_revision, saved_data, saved_at
  from public.user_data as row_data
  where row_data.user_id = current_user_id
  for update;

  if not found then
    return query select 0::bigint, '{}'::jsonb, null::timestamptz, true;
    return;
  end if;

  if saved_revision <> _expected_revision then
    return query select saved_revision, saved_data, saved_at, true;
    return;
  end if;

  if saved_data is not distinct from _data then
    return query select saved_revision, saved_data, saved_at, false;
    return;
  end if;

  update public.user_data as row_data
  set data = _data,
      updated_at = pg_catalog.clock_timestamp(),
      revision = saved_revision + 1
  where row_data.user_id = current_user_id
  returning row_data.revision, row_data.data, row_data.updated_at
  into saved_revision, saved_data, saved_at;

  return query select saved_revision, saved_data, saved_at, false;
end;
$function$;

revoke all on function public.save_user_data_snapshot(jsonb, bigint) from public, anon;
grant execute on function public.save_user_data_snapshot(jsonb, bigint) to authenticated;

-- Supabase Realtime publishes only owner-visible changes because user_data keeps RLS enabled.
alter table public.user_data replica identity full;
do $realtime$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'user_data'
    ) then
    alter publication supabase_realtime add table public.user_data;
  end if;
end;
$realtime$;

-- Family transactions are already row-based and RLS-protected. Add optimistic edit
-- versions so two devices cannot silently overwrite the same shared transaction.
alter table public.family_transactions
  add column if not exists revision bigint not null default 1,
  add column if not exists updated_at timestamptz not null default pg_catalog.now();
alter table public.family_transactions enable row level security;

do $family_constraint$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.family_transactions'::regclass
      and conname = 'family_transactions_revision_positive'
  ) then
    alter table public.family_transactions
      add constraint family_transactions_revision_positive check (revision > 0);
  end if;
end;
$family_constraint$;

create or replace function public.bump_family_transaction_revision()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  new.revision := old.revision + 1;
  new.updated_at := pg_catalog.clock_timestamp();
  return new;
end;
$function$;

revoke all on function public.bump_family_transaction_revision() from public, anon, authenticated;
drop trigger if exists family_transactions_bump_revision on public.family_transactions;
create trigger family_transactions_bump_revision
  before update on public.family_transactions
  for each row execute function public.bump_family_transaction_revision();

alter table public.family_transactions replica identity full;
do $family_realtime$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
    and not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'family_transactions'
    ) then
    alter publication supabase_realtime add table public.family_transactions;
  end if;
end;
$family_realtime$;

commit;
notify pgrst, 'reload schema';

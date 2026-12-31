-- KRST Budget schema. Apply in the Supabase SQL Editor for new or existing projects.
create extension if not exists pgcrypto;
create table if not exists public.profiles(id uuid primary key references auth.users(id) on delete cascade, full_name text, avatar_url text, created_at timestamptz not null default now());
create table if not exists public.workspaces(id uuid primary key default gen_random_uuid(), name text not null, type text not null check(type in ('individual','shared')), invite_code text unique, created_by uuid not null references auth.users(id), created_at timestamptz not null default now(), check(type='shared' or invite_code is null));
create table if not exists public.workspace_members(workspace_id uuid not null references public.workspaces(id) on delete cascade, user_id uuid not null constraint workspace_members_user_id_profiles_fkey references public.profiles(id) on delete cascade, role text not null default 'contributor' check(role in ('admin','contributor','viewer')), created_at timestamptz not null default now(), primary key(workspace_id,user_id));
-- Existing installs created user_id -> auth.users, which PostgREST cannot use to embed profiles.
-- NOT VALID keeps existing rows from blocking the upgrade while enforcing future writes.
do $$ begin
  if not exists(select 1 from pg_constraint where conrelid='public.workspace_members'::regclass and conname='workspace_members_user_id_profiles_fkey') then
    alter table public.workspace_members add constraint workspace_members_user_id_profiles_fkey foreign key(user_id) references public.profiles(id) on delete cascade not valid;
  end if;
end $$;
create table if not exists public.wallets(id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces(id) on delete cascade, owner_id uuid not null references auth.users(id), name text not null, type text not null check(type in ('cash','bank','ewallet')), balance numeric(14,2) not null default 0, is_private boolean not null default false, archived_at timestamptz, created_at timestamptz not null default now());
alter table public.wallets add column if not exists archived_at timestamptz;
create table if not exists public.categories(id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces(id) on delete cascade, name text not null, icon text not null default 'â€¢', monthly_limit numeric(14,2) not null default 0 check(monthly_limit>=0), unique(workspace_id,name));
create table if not exists public.transactions(id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces(id) on delete cascade, wallet_id uuid not null references public.wallets(id), category_id uuid references public.categories(id) on delete set null, logged_by_user_id uuid not null references auth.users(id), type text not null check(type in ('expense','income','transfer')), amount numeric(14,2) not null check(amount>0), note text, transfer_id uuid, transaction_date date not null default current_date, created_at timestamptz not null default now());
-- Upgrade existing installations before any index, backfill, or trigger references this column.
alter table public.transactions add column if not exists transfer_id uuid;
alter table public.transactions add column if not exists income_source text;
create or replace function public.krst_member(wid uuid) returns boolean language sql stable security definer set search_path=public as $$ select exists(select 1 from public.workspace_members where workspace_id=wid and user_id=auth.uid()) $$;
create or replace function public.krst_editor(wid uuid) returns boolean language sql stable security definer set search_path=public as $$ select exists(select 1 from public.workspace_members where workspace_id=wid and user_id=auth.uid() and role in ('admin','contributor')) $$;
create index if not exists transactions_transfer_id_idx on public.transactions(transfer_id) where transfer_id is not null;
create unique index if not exists transactions_transfer_leg_unique_idx on public.transactions(transfer_id,type) where transfer_id is not null;
do $$ begin
  if not exists(select 1 from pg_constraint where conrelid='public.transactions'::regclass and conname='transactions_transfer_type_check') then
    alter table public.transactions add constraint transactions_transfer_type_check check(transfer_id is null or type in ('expense','income')) not valid;
  end if;
end $$;
-- Link legacy two-row transfers by their shared metadata so they can be deleted atomically.
with expenses as (
  select id,workspace_id,amount,transaction_date,logged_by_user_id,note,row_number() over(partition by workspace_id,amount,transaction_date,logged_by_user_id,note order by created_at,id) as pair_no
  from public.transactions where type='expense' and note like '[Transfer]%' and transfer_id is null
), incomes as (
  select id,workspace_id,amount,transaction_date,logged_by_user_id,note,row_number() over(partition by workspace_id,amount,transaction_date,logged_by_user_id,note order by created_at,id) as pair_no
  from public.transactions where type='income' and note like '[Transfer]%' and transfer_id is null
), pairs as (
  select e.id as expense_id,i.id as income_id,gen_random_uuid() as transfer_id
  from expenses e join incomes i using(workspace_id,amount,transaction_date,logged_by_user_id,note,pair_no)
)
update public.transactions t set transfer_id=p.transfer_id from pairs p where t.id=p.expense_id or t.id=p.income_id;
create or replace function public.krst_admin(wid uuid) returns boolean language sql stable security definer set search_path=public as $$ select exists(select 1 from public.workspace_members where workspace_id=wid and user_id=auth.uid() and role='admin') $$;
create or replace function public.krst_wallet_visible(wid uuid, owner uuid, private_wallet boolean) returns boolean language sql stable security definer set search_path=public as $$ select public.krst_member(wid) and (not private_wallet or owner=auth.uid()) $$;
create or replace function public.krst_balance_trigger() returns trigger language plpgsql security definer set search_path=public as $$ begin if tg_op in ('UPDATE','DELETE') then update public.wallets set balance=balance+case when old.type='income' then -old.amount else old.amount end where id=old.wallet_id; end if; if tg_op in ('INSERT','UPDATE') then update public.wallets set balance=balance+case when new.type='income' then new.amount else -new.amount end where id=new.wallet_id; end if; if tg_op='DELETE' then return old; end if; return new; end $$;
create or replace function public.krst_transaction_workspace_guard() returns trigger language plpgsql security definer set search_path=public as $$ begin
  if tg_op='UPDATE' then
    if new.workspace_id<>old.workspace_id or new.logged_by_user_id<>old.logged_by_user_id then raise exception 'Transaction workspace and creator cannot be changed'; end if;
    if new.transfer_id is distinct from old.transfer_id then raise exception 'Transfer linkage cannot be changed'; end if;
    if new.transfer_id is not null then raise exception 'Edit or delete both sides of a transfer together'; end if;
  end if;
  if not exists(select 1 from public.wallets where id=new.wallet_id and workspace_id=new.workspace_id and archived_at is null) then raise exception 'Wallet must belong to the transaction workspace and be active'; end if;
  if new.category_id is not null and not exists(select 1 from public.categories where id=new.category_id and workspace_id=new.workspace_id) then raise exception 'Category must belong to the transaction workspace'; end if;
  return new;
end $$;
drop trigger if exists krst_transaction_workspace_guard on public.transactions;
create trigger krst_transaction_workspace_guard before insert or update on public.transactions for each row execute function public.krst_transaction_workspace_guard();
create or replace function public.krst_delete_transfer_pair() returns trigger language plpgsql security definer set search_path=public as $$ begin if old.transfer_id is not null and pg_trigger_depth()=1 then delete from public.transactions where transfer_id=old.transfer_id and id<>old.id; end if; return old; end $$;
drop trigger if exists krst_delete_transfer_pair on public.transactions;
create trigger krst_delete_transfer_pair after delete on public.transactions for each row execute function public.krst_delete_transfer_pair();
create or replace function public.krst_transfer_pair_guard() returns trigger language plpgsql security definer set search_path=public as $$ declare gid uuid; leg_count integer; pair_ok boolean; begin
  gid=case when tg_op='DELETE' then old.transfer_id else new.transfer_id end;
  if gid is null then return null; end if;
  select count(*) into leg_count from public.transactions where transfer_id=gid;
  if leg_count=0 then return null; end if;
  select exists(
    select 1 from public.transactions e join public.transactions i
      on i.transfer_id=e.transfer_id and i.type='income' and e.type='expense'
      and i.workspace_id=e.workspace_id and i.wallet_id<>e.wallet_id and i.amount=e.amount and i.transaction_date=e.transaction_date
      and i.logged_by_user_id=e.logged_by_user_id and i.note is not distinct from e.note
    where e.transfer_id=gid
  ) into pair_ok;
  if leg_count<>2 or not pair_ok then raise exception 'A transfer must have one matching debit and credit'; end if;
  return null;
end $$;
drop trigger if exists krst_transfer_pair_guard on public.transactions;
create constraint trigger krst_transfer_pair_guard after insert or update or delete on public.transactions deferrable initially deferred for each row execute function public.krst_transfer_pair_guard();
create or replace function public.krst_wallet_update_guard() returns trigger language plpgsql security definer set search_path=public as $$ begin
  if new.owner_id<>old.owner_id or new.workspace_id<>old.workspace_id then raise exception 'Wallet owner and workspace cannot be changed'; end if;
  if new.balance is distinct from old.balance and pg_trigger_depth()=1 then raise exception 'Wallet balance changes must come from transactions'; end if;
  if new.is_private is distinct from old.is_private and old.owner_id<>auth.uid() then raise exception 'Only the wallet owner can change privacy'; end if;
  return new;
end $$;
drop trigger if exists krst_wallet_update_guard on public.wallets;
create trigger krst_wallet_update_guard before update on public.wallets for each row execute function public.krst_wallet_update_guard();
create index if not exists transactions_workspace_date_created_idx on public.transactions(workspace_id,transaction_date desc,created_at desc);
create index if not exists transactions_workspace_created_id_idx on public.transactions(workspace_id,created_at desc,id asc);
drop trigger if exists krst_transaction_balance on public.transactions;
create trigger krst_transaction_balance after insert or update or delete on public.transactions for each row execute function public.krst_balance_trigger();
create or replace function public.krst_personal_workspace(workspace_name text default 'Personal Budget') returns uuid language plpgsql security definer set search_path=public as $$ declare wid uuid; begin if auth.uid() is null then raise exception 'Sign in required'; end if; insert into public.workspaces(name,type,created_by) values(workspace_name,'individual',auth.uid()) returning id into wid; insert into public.workspace_members(workspace_id,user_id,role) values(wid,auth.uid(),'admin'); insert into public.wallets(workspace_id,owner_id,name,type) values(wid,auth.uid(),'Cash','cash'); return wid; end $$;
create or replace function public.krst_shared_workspace(workspace_name text) returns table(workspace_id uuid,invite_code text) language plpgsql security definer set search_path=public as $$ declare wid uuid; code text; begin if auth.uid() is null then raise exception 'Sign in required'; end if; loop code=upper(substr(encode(gen_random_bytes(8),'hex'),1,6)); exit when not exists(select 1 from public.workspaces where workspaces.invite_code=code); end loop; insert into public.workspaces(name,type,invite_code,created_by) values(workspace_name,'shared',code,auth.uid()) returning id into wid; insert into public.workspace_members(workspace_id,user_id,role) values(wid,auth.uid(),'admin'); return query select wid,code; end $$;
create or replace function public.krst_join_workspace(code text) returns uuid language plpgsql security definer set search_path=public as $$ declare wid uuid; begin if auth.uid() is null then raise exception 'Sign in required'; end if; select id into wid from public.workspaces where invite_code=upper(trim(code)) and type='shared'; if wid is null then raise exception 'Invalid invite code'; end if; insert into public.workspace_members(workspace_id,user_id,role) values(wid,auth.uid(),'contributor') on conflict do nothing; return wid; end $$;
create or replace function public.krst_rotate_invite_code(wid uuid) returns text language plpgsql security definer set search_path=public as $$ declare code text; begin
  if auth.uid() is null or not public.krst_admin(wid) then raise exception 'Workspace admin required'; end if;
  if not exists(select 1 from public.workspaces where id=wid and type='shared') then raise exception 'Shared workspace required'; end if;
  loop
    code=upper(substr(encode(gen_random_bytes(8),'hex'),1,6));
    exit when not exists(select 1 from public.workspaces where invite_code=code);
  end loop;
  update public.workspaces set invite_code=code where id=wid;
  return code;
end $$;
create table if not exists public.savings_goals(id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces(id) on delete cascade, name text not null, target_amount numeric(14,2) not null check(target_amount>0), saved_amount numeric(14,2) not null default 0 check(saved_amount>=0), target_date date, created_by uuid not null references auth.users(id), created_at timestamptz not null default now());
create table if not exists public.recurring_transactions(id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces(id) on delete cascade, wallet_id uuid not null references public.wallets(id) on delete cascade, category_id uuid references public.categories(id) on delete set null, created_by uuid not null references auth.users(id), type text not null check(type in ('expense','income')), amount numeric(14,2) not null check(amount>0), note text, cadence text not null check(cadence in ('weekly','monthly')), next_run_date date not null, active boolean not null default true, created_at timestamptz not null default now());
create index if not exists savings_goals_workspace_idx on public.savings_goals(workspace_id,created_at desc);
create index if not exists recurring_transactions_workspace_due_idx on public.recurring_transactions(workspace_id,active,next_run_date);
alter table public.recurring_transactions add column if not exists income_source text;
create or replace function public.krst_add_goal_savings(gid uuid, contribution numeric) returns numeric language plpgsql security definer set search_path=public as $$ declare total numeric(14,2); begin
  if auth.uid() is null or contribution is null or contribution<=0 then raise exception 'Enter a positive contribution'; end if;
  update public.savings_goals set saved_amount=saved_amount+contribution where id=gid and public.krst_editor(workspace_id) returning saved_amount into total;
  if total is null then raise exception 'Savings goal not found or access denied'; end if;
  return total;
end $$;
create or replace function public.krst_process_recurring(rid uuid) returns date language plpgsql security definer set search_path=public as $$ declare r public.recurring_transactions%rowtype; next_date date; begin
  select * into r from public.recurring_transactions where id=rid for update;
  if not found or auth.uid() is null or not public.krst_editor(r.workspace_id) then raise exception 'Recurring transaction not found or access denied'; end if;
  if not r.active then raise exception 'This recurring transaction is paused'; end if;
  if not public.krst_wallet_visible(r.workspace_id,(select owner_id from public.wallets where id=r.wallet_id),(select is_private from public.wallets where id=r.wallet_id)) then raise exception 'This wallet is not available to you'; end if;
  insert into public.transactions(workspace_id,wallet_id,category_id,income_source,logged_by_user_id,type,amount,note,transaction_date)
    values(r.workspace_id,r.wallet_id,r.category_id,r.income_source,auth.uid(),r.type,r.amount,r.note,r.next_run_date);
  next_date=case when r.cadence='weekly' then r.next_run_date+7 else (r.next_run_date+interval '1 month')::date end;
  update public.recurring_transactions set next_run_date=next_date where id=rid;
  return next_date;
end $$;
alter table public.savings_goals enable row level security;
alter table public.recurring_transactions enable row level security;
drop policy if exists p_savings_goals_select on public.savings_goals; create policy p_savings_goals_select on public.savings_goals for select to authenticated using(public.krst_member(workspace_id));
drop policy if exists p_savings_goals_insert on public.savings_goals; create policy p_savings_goals_insert on public.savings_goals for insert to authenticated with check(created_by=auth.uid() and public.krst_editor(workspace_id));
drop policy if exists p_savings_goals_update on public.savings_goals; create policy p_savings_goals_update on public.savings_goals for update to authenticated using(public.krst_editor(workspace_id)) with check(public.krst_editor(workspace_id));
drop policy if exists p_savings_goals_delete on public.savings_goals; create policy p_savings_goals_delete on public.savings_goals for delete to authenticated using(public.krst_editor(workspace_id));
drop policy if exists p_recurring_transactions_select on public.recurring_transactions; create policy p_recurring_transactions_select on public.recurring_transactions for select to authenticated using(public.krst_editor(workspace_id) and exists(select 1 from public.wallets w where w.id=recurring_transactions.wallet_id and public.krst_wallet_visible(w.workspace_id,w.owner_id,w.is_private)));
drop policy if exists p_recurring_transactions_insert on public.recurring_transactions; create policy p_recurring_transactions_insert on public.recurring_transactions for insert to authenticated with check(created_by=auth.uid() and public.krst_editor(workspace_id) and exists(select 1 from public.wallets w where w.id=recurring_transactions.wallet_id and w.workspace_id=recurring_transactions.workspace_id and public.krst_wallet_visible(w.workspace_id,w.owner_id,w.is_private)));
drop policy if exists p_recurring_transactions_update on public.recurring_transactions; create policy p_recurring_transactions_update on public.recurring_transactions for update to authenticated using(public.krst_editor(workspace_id)) with check(public.krst_editor(workspace_id));
drop policy if exists p_recurring_transactions_delete on public.recurring_transactions; create policy p_recurring_transactions_delete on public.recurring_transactions for delete to authenticated using(public.krst_editor(workspace_id));
alter table public.profiles enable row level security; alter table public.workspaces enable row level security; alter table public.workspace_members enable row level security; alter table public.wallets enable row level security; alter table public.categories enable row level security; alter table public.transactions enable row level security;
drop policy if exists p_profile_select on public.profiles; create policy p_profile_select on public.profiles for select to authenticated using(id=auth.uid() or exists(select 1 from public.workspace_members a join public.workspace_members b using(workspace_id) where a.user_id=auth.uid() and b.user_id=profiles.id));
drop policy if exists p_profile_insert on public.profiles; create policy p_profile_insert on public.profiles for insert to authenticated with check(id=auth.uid());
drop policy if exists p_profile_update on public.profiles; create policy p_profile_update on public.profiles for update to authenticated using(id=auth.uid()) with check(id=auth.uid());
drop policy if exists p_workspace_select on public.workspaces; create policy p_workspace_select on public.workspaces for select to authenticated using(public.krst_member(id));
drop policy if exists p_workspace_insert on public.workspaces; create policy p_workspace_insert on public.workspaces for insert to authenticated with check(created_by=auth.uid());
drop policy if exists p_member_select on public.workspace_members; create policy p_member_select on public.workspace_members for select to authenticated using(public.krst_member(workspace_id));
drop policy if exists p_member_insert on public.workspace_members;
drop policy if exists p_member_update on public.workspace_members; create policy p_member_update on public.workspace_members for update to authenticated using(public.krst_admin(workspace_id)) with check(public.krst_admin(workspace_id));
drop policy if exists p_member_delete on public.workspace_members; create policy p_member_delete on public.workspace_members for delete to authenticated using(user_id=auth.uid() or public.krst_admin(workspace_id));
create or replace function public.krst_member_admin_guard() returns trigger language plpgsql security definer set search_path=public as $$ declare remaining_admins integer; begin
  if tg_op='UPDATE' then
    if new.workspace_id<>old.workspace_id or new.user_id<>old.user_id then raise exception 'Membership identity cannot be changed'; end if;
    if old.role='admin' and new.role<>'admin' then
      select count(*) into remaining_admins from public.workspace_members where workspace_id=old.workspace_id and user_id<>old.user_id and role='admin';
      if remaining_admins=0 then raise exception 'A workspace must keep at least one admin'; end if;
    end if;
    return new;
  end if;
  if old.role='admin' then
    select count(*) into remaining_admins from public.workspace_members where workspace_id=old.workspace_id and user_id<>old.user_id and role='admin';
    if remaining_admins=0 then raise exception 'A workspace must keep at least one admin'; end if;
  end if;
  return old;
end $$;
drop trigger if exists krst_member_admin_guard on public.workspace_members;
create trigger krst_member_admin_guard before update or delete on public.workspace_members for each row execute function public.krst_member_admin_guard();
drop policy if exists p_wallet_select on public.wallets; create policy p_wallet_select on public.wallets for select to authenticated using(public.krst_wallet_visible(workspace_id,owner_id,is_private));
drop policy if exists p_wallet_insert on public.wallets; create policy p_wallet_insert on public.wallets for insert to authenticated with check(public.krst_editor(workspace_id) and owner_id=auth.uid());
drop policy if exists p_wallet_update on public.wallets; create policy p_wallet_update on public.wallets for update to authenticated using(public.krst_editor(workspace_id) and public.krst_wallet_visible(workspace_id,owner_id,is_private)) with check(public.krst_editor(workspace_id) and owner_id=auth.uid());
drop policy if exists p_wallet_delete on public.wallets; create policy p_wallet_delete on public.wallets for delete to authenticated using(public.krst_editor(workspace_id) and public.krst_wallet_visible(workspace_id,owner_id,is_private));
drop policy if exists p_category_select on public.categories; create policy p_category_select on public.categories for select to authenticated using(public.krst_member(workspace_id));
drop policy if exists p_category_write on public.categories; create policy p_category_write on public.categories for all to authenticated using(public.krst_editor(workspace_id)) with check(public.krst_editor(workspace_id));
drop policy if exists p_transaction_select on public.transactions; create policy p_transaction_select on public.transactions for select to authenticated using(exists(select 1 from public.wallets w where w.id=transactions.wallet_id and w.workspace_id=transactions.workspace_id and public.krst_wallet_visible(w.workspace_id,w.owner_id,w.is_private)));
drop policy if exists p_transaction_insert on public.transactions; create policy p_transaction_insert on public.transactions for insert to authenticated with check(logged_by_user_id=auth.uid() and public.krst_editor(workspace_id) and exists(select 1 from public.wallets w where w.id=transactions.wallet_id and w.workspace_id=transactions.workspace_id and public.krst_wallet_visible(w.workspace_id,w.owner_id,w.is_private)) and (category_id is null or exists(select 1 from public.categories c where c.id=transactions.category_id and c.workspace_id=transactions.workspace_id)));
drop policy if exists p_transaction_update on public.transactions; create policy p_transaction_update on public.transactions for update to authenticated using(public.krst_editor(workspace_id)) with check(public.krst_editor(workspace_id) and exists(select 1 from public.wallets w where w.id=transactions.wallet_id and w.workspace_id=transactions.workspace_id and public.krst_wallet_visible(w.workspace_id,w.owner_id,w.is_private)) and (category_id is null or exists(select 1 from public.categories c where c.id=transactions.category_id and c.workspace_id=transactions.workspace_id)));
drop policy if exists p_transaction_delete on public.transactions; create policy p_transaction_delete on public.transactions for delete to authenticated using(public.krst_editor(workspace_id));
grant usage on schema public to authenticated; grant select,insert,update on public.profiles to authenticated; grant select,insert,update,delete on public.workspaces,public.workspace_members,public.wallets,public.categories,public.transactions to authenticated;
grant execute on function public.krst_personal_workspace(text),public.krst_shared_workspace(text),public.krst_join_workspace(text),public.krst_rotate_invite_code(uuid) to authenticated;
grant select,insert,delete on public.savings_goals to authenticated;
grant select,insert,update,delete on public.recurring_transactions to authenticated;
revoke all on function public.krst_add_goal_savings(uuid,numeric),public.krst_process_recurring(uuid) from public,anon;
grant execute on function public.krst_add_goal_savings(uuid,numeric),public.krst_process_recurring(uuid) to authenticated;
notify pgrst, 'reload schema';

-- Account preferences and safe account removal. Currency is a workspace-wide
-- display unit; changing it never converts stored amounts.
alter table public.profiles add column if not exists time_zone text not null default 'Asia/Manila';
alter table public.workspaces add column if not exists currency_code text not null default 'PHP';
alter table public.workspaces drop constraint if exists workspaces_currency_code_check;
alter table public.workspaces add constraint workspaces_currency_code_check check(currency_code in ('PHP','USD','SGD','AUD','EUR','GBP','JPY'));
alter table public.transactions alter column logged_by_user_id drop not null;
create or replace function public.krst_admin(wid uuid) returns boolean language sql stable security definer set search_path=public as $$ select exists(select 1 from public.workspace_members where workspace_id=wid and user_id=auth.uid() and role='admin') $$;
drop policy if exists p_workspace_update on public.workspaces;
create policy p_workspace_update on public.workspaces for update to authenticated using(public.krst_admin(id)) with check(public.krst_admin(id));

create or replace function public.krst_prepare_account_deletion(target_user uuid)
returns void language plpgsql security definer set search_path=public,auth as $$
declare membership record; admin_id uuid; member_count integer;
begin
  if auth.role()<>'service_role' or target_user is null then raise exception 'Service role required'; end if;
  for membership in
    select wm.workspace_id,w.type from public.workspace_members wm join public.workspaces w on w.id=wm.workspace_id where wm.user_id=target_user
  loop
    select count(*) into member_count from public.workspace_members where workspace_id=membership.workspace_id;
    if membership.type='individual' or member_count=1 then
      delete from public.workspaces where id=membership.workspace_id;
      continue;
    end if;
    select user_id into admin_id from public.workspace_members where workspace_id=membership.workspace_id and user_id<>target_user and role='admin' order by created_at limit 1;
    if admin_id is null then
      select user_id into admin_id from public.workspace_members where workspace_id=membership.workspace_id and user_id<>target_user order by created_at limit 1;
      update public.workspace_members set role='admin' where workspace_id=membership.workspace_id and user_id=admin_id;
    end if;
    update public.wallets set owner_id=admin_id where workspace_id=membership.workspace_id and owner_id=target_user;
    update public.transactions set logged_by_user_id=null where workspace_id=membership.workspace_id and logged_by_user_id=target_user;
    update public.savings_goals set created_by=admin_id where workspace_id=membership.workspace_id and created_by=target_user;
    update public.recurring_transactions set created_by=admin_id where workspace_id=membership.workspace_id and created_by=target_user;
    update public.workspaces set created_by=admin_id where id=membership.workspace_id and created_by=target_user;
    delete from public.workspace_members where workspace_id=membership.workspace_id and user_id=target_user;
  end loop;
end $$;
revoke all on function public.krst_prepare_account_deletion(uuid) from public,anon,authenticated;
grant execute on function public.krst_prepare_account_deletion(uuid) to service_role;

-- Parent workspace deletion may cascade through its admin membership; only skip
-- the last-admin guard for such cascading deletes.
create or replace function public.krst_member_admin_guard() returns trigger language plpgsql security definer set search_path=public as $$ declare remaining_admins integer; begin
  if tg_op='UPDATE' then
    if new.workspace_id<>old.workspace_id or new.user_id<>old.user_id then raise exception 'Membership identity cannot be changed'; end if;
    if old.role='admin' and new.role<>'admin' then
      select count(*) into remaining_admins from public.workspace_members where workspace_id=old.workspace_id and user_id<>old.user_id and role='admin';
      if remaining_admins=0 then raise exception 'A workspace must keep at least one admin'; end if;
    end if;
    return new;
  end if;
  if pg_trigger_depth()>1 then return old; end if;
  if old.role='admin' then
    select count(*) into remaining_admins from public.workspace_members where workspace_id=old.workspace_id and user_id<>old.user_id and role='admin';
    if remaining_admins=0 then raise exception 'A workspace must keep at least one admin'; end if;
  end if;
  return old;
end $$;

create or replace function public.krst_prepare_account_deletion(target_user uuid)
returns void language plpgsql security definer set search_path=public,auth as $$
declare membership record; admin_id uuid; member_count integer;
begin
  if auth.role()<>'service_role' or target_user is null then raise exception 'Service role required'; end if;
  for membership in
    select wm.workspace_id,w.type from public.workspace_members wm join public.workspaces w on w.id=wm.workspace_id where wm.user_id=target_user
  loop
    select count(*) into member_count from public.workspace_members where workspace_id=membership.workspace_id;
    if membership.type='individual' or member_count=1 then
      delete from public.workspaces where id=membership.workspace_id;
      continue;
    end if;
    select user_id into admin_id from public.workspace_members where workspace_id=membership.workspace_id and user_id<>target_user and role='admin' order by created_at limit 1;
    if admin_id is null then
      select user_id into admin_id from public.workspace_members where workspace_id=membership.workspace_id and user_id<>target_user order by created_at limit 1;
      update public.workspace_members set role='admin' where workspace_id=membership.workspace_id and user_id=admin_id;
    end if;
    delete from public.recurring_transactions where workspace_id=membership.workspace_id and wallet_id in (select id from public.wallets where workspace_id=membership.workspace_id and owner_id=target_user and is_private);
    delete from public.transactions where workspace_id=membership.workspace_id and (wallet_id in (select id from public.wallets where workspace_id=membership.workspace_id and owner_id=target_user and is_private) or transfer_id in (select transfer_id from public.transactions where workspace_id=membership.workspace_id and wallet_id in (select id from public.wallets where workspace_id=membership.workspace_id and owner_id=target_user and is_private) and transfer_id is not null));
    delete from public.wallets where workspace_id=membership.workspace_id and owner_id=target_user and is_private;
    update public.wallets set owner_id=admin_id where workspace_id=membership.workspace_id and owner_id=target_user;
    update public.transactions set logged_by_user_id=null where workspace_id=membership.workspace_id and logged_by_user_id=target_user;
    update public.savings_goals set created_by=admin_id where workspace_id=membership.workspace_id and created_by=target_user;
    update public.recurring_transactions set created_by=admin_id where workspace_id=membership.workspace_id and created_by=target_user;
    update public.workspaces set created_by=admin_id where id=membership.workspace_id and created_by=target_user;
    delete from public.workspace_members where workspace_id=membership.workspace_id and user_id=target_user;
  end loop;
end $$;
alter table public.profiles drop constraint if exists profiles_time_zone_check;
alter table public.profiles add constraint profiles_time_zone_check check(time_zone in ('Asia/Manila','Asia/Singapore','Asia/Tokyo','Asia/Dubai','Europe/London','Europe/Paris','America/New_York','America/Los_Angeles','Australia/Sydney','UTC'));
alter table public.workspaces drop constraint if exists workspaces_currency_code_check;
alter table public.workspaces add constraint workspaces_currency_code_check check(currency_code in ('PHP','USD','SGD','AUD','EUR','GBP','JPY','MYR','IDR','INR','CAD','CNY','NZD'));
alter table public.profiles drop constraint if exists profiles_time_zone_check;
alter table public.profiles add constraint profiles_time_zone_check check(time_zone in ('Asia/Manila','Asia/Singapore','Asia/Kuala_Lumpur','Asia/Jakarta','Asia/Tokyo','Asia/Seoul','Asia/Kolkata','Asia/Dubai','Europe/London','Europe/Paris','Europe/Berlin','America/New_York','America/Toronto','America/Chicago','America/Los_Angeles','Australia/Sydney','Pacific/Auckland','UTC'));

-- Include orphaned references from members removed before account deletion.
create or replace function public.krst_prepare_account_deletion(target_user uuid)
returns void language plpgsql security definer set search_path=public,auth as $$
declare membership record; admin_id uuid; member_count integer;
begin
  if auth.role()<>'service_role' or target_user is null then raise exception 'Service role required'; end if;
  for membership in
    select w.id as workspace_id,w.type,exists(select 1 from public.workspace_members m where m.workspace_id=w.id and m.user_id=target_user) as target_is_member
    from public.workspaces w
    where exists(select 1 from public.workspace_members m where m.workspace_id=w.id and m.user_id=target_user)
      or w.created_by=target_user
      or exists(select 1 from public.wallets x where x.workspace_id=w.id and x.owner_id=target_user)
      or exists(select 1 from public.transactions x where x.workspace_id=w.id and x.logged_by_user_id=target_user)
      or exists(select 1 from public.savings_goals x where x.workspace_id=w.id and x.created_by=target_user)
      or exists(select 1 from public.recurring_transactions x where x.workspace_id=w.id and x.created_by=target_user)
  loop
    select count(*) into member_count from public.workspace_members where workspace_id=membership.workspace_id;
    if membership.type='individual' or (membership.target_is_member and member_count=1) then
      delete from public.workspaces where id=membership.workspace_id;
      continue;
    end if;
    select user_id into admin_id from public.workspace_members where workspace_id=membership.workspace_id and user_id<>target_user and role='admin' order by created_at limit 1;
    if admin_id is null then
      select user_id into admin_id from public.workspace_members where workspace_id=membership.workspace_id and user_id<>target_user order by created_at limit 1;
      if admin_id is null then
        delete from public.workspaces where id=membership.workspace_id;
        continue;
      end if;
      update public.workspace_members set role='admin' where workspace_id=membership.workspace_id and user_id=admin_id;
    end if;
    delete from public.recurring_transactions where workspace_id=membership.workspace_id and wallet_id in (select id from public.wallets where workspace_id=membership.workspace_id and owner_id=target_user and is_private);
    delete from public.transactions where workspace_id=membership.workspace_id and (wallet_id in (select id from public.wallets where workspace_id=membership.workspace_id and owner_id=target_user and is_private) or transfer_id in (select transfer_id from public.transactions where workspace_id=membership.workspace_id and wallet_id in (select id from public.wallets where workspace_id=membership.workspace_id and owner_id=target_user and is_private) and transfer_id is not null));
    delete from public.wallets where workspace_id=membership.workspace_id and owner_id=target_user and is_private;
    update public.wallets set owner_id=admin_id where workspace_id=membership.workspace_id and owner_id=target_user;
    update public.transactions set logged_by_user_id=null where workspace_id=membership.workspace_id and logged_by_user_id=target_user;
    update public.savings_goals set created_by=admin_id where workspace_id=membership.workspace_id and created_by=target_user;
    update public.recurring_transactions set created_by=admin_id where workspace_id=membership.workspace_id and created_by=target_user;
    update public.workspaces set created_by=admin_id where id=membership.workspace_id and created_by=target_user;
    if membership.target_is_member then delete from public.workspace_members where workspace_id=membership.workspace_id and user_id=target_user; end if;
  end loop;
end $$;

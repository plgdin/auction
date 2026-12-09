-- ============================================================================
-- Migration: 20261209000000_varshini_seller_affiliate.sql
-- Description:
--   1. Adds seller-referral mode and platform-fee commission basis to affiliates.
--   2. Provisions exclusive active affiliate account for varshinisprabhu
--      (code = 'varshinisprabhu', 1% of Lelam's 10% platform commission).
--   3. Restricts personal affiliate dashboard & applications exclusively to
--      varshinisprabhu.
--   4. Attributes seller signups via referral_code metadata or ?ref= and
--      credits seller-referral commissions on paid orders.
-- ============================================================================

-- 1. Extend affiliate schema for seller referrals & platform-fee basis
alter table public.affiliate_accounts
  add column if not exists referral_mode text not null default 'buyer',
  add column if not exists commission_basis text not null default 'subtotal';

alter table public.affiliate_accounts
  drop constraint if exists affiliate_accounts_referral_mode_check;
alter table public.affiliate_accounts
  add constraint affiliate_accounts_referral_mode_check
  check (referral_mode in ('buyer', 'seller', 'both'));

alter table public.affiliate_accounts
  drop constraint if exists affiliate_accounts_commission_basis_check;
alter table public.affiliate_accounts
  add constraint affiliate_accounts_commission_basis_check
  check (commission_basis in ('subtotal', 'platform_fee'));

alter table public.affiliate_commissions
  add column if not exists platform_commission_paise integer,
  add column if not exists referral_type text not null default 'buyer';

alter table public.affiliate_commissions
  drop constraint if exists affiliate_commissions_referral_type_check;
alter table public.affiliate_commissions
  add constraint affiliate_commissions_referral_type_check
  check (referral_type in ('buyer', 'seller'));

-- 2. Provision varshinisprabhu's exclusive seller-referral affiliate account
do $$
declare
  v_profile public.profiles;
  v_existing_by_user public.affiliate_accounts;
  v_existing_by_code public.affiliate_accounts;
begin
  select * into v_profile
  from public.profiles
  where split_part(lower(email), '@', 1) = 'varshinisprabhu'
     or regexp_replace(lower(full_name), '[^a-z0-9]', '', 'g') = 'varshinisprabhu'
  order by created_at asc
  limit 1;

  select * into v_existing_by_code
  from public.affiliate_accounts
  where lower(code) = 'varshinisprabhu'
  limit 1;

  if v_profile.id is not null then
    select * into v_existing_by_user
    from public.affiliate_accounts
    where user_id = v_profile.id
    limit 1;
  end if;

  if v_existing_by_code.id is not null then
    update public.affiliate_accounts
    set user_id = coalesce(user_id, v_profile.id),
        display_name = coalesce(nullif(v_profile.full_name, ''), display_name, 'varshinisprabhu'),
        contact_email = coalesce(nullif(v_profile.email, ''), contact_email, 'varshinisprabhu@gmail.com'),
        kind = 'creator',
        code = 'varshinisprabhu',
        status = 'active',
        commission_pct = 1.00,
        referral_mode = 'seller',
        commission_basis = 'platform_fee',
        updated_at = now()
    where id = v_existing_by_code.id;
  elsif v_existing_by_user.id is not null then
    update public.affiliate_accounts
    set display_name = coalesce(nullif(v_profile.full_name, ''), display_name, 'varshinisprabhu'),
        contact_email = coalesce(nullif(v_profile.email, ''), contact_email, 'varshinisprabhu@gmail.com'),
        kind = 'creator',
        code = 'varshinisprabhu',
        status = 'active',
        commission_pct = 1.00,
        referral_mode = 'seller',
        commission_basis = 'platform_fee',
        updated_at = now()
    where id = v_existing_by_user.id;
  else
    insert into public.affiliate_accounts (
      user_id,
      display_name,
      contact_email,
      kind,
      code,
      status,
      commission_pct,
      referral_mode,
      commission_basis
    ) values (
      v_profile.id,
      coalesce(nullif(v_profile.full_name, ''), 'varshinisprabhu'),
      coalesce(nullif(v_profile.email, ''), 'varshinisprabhu@gmail.com'),
      'creator',
      'varshinisprabhu',
      'active',
      1.00,
      'seller',
      'platform_fee'
    );
  end if;
end $$;

-- 3. Auto-link varshinisprabhu & attribute referral_code on new user creation
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
  v_seller boolean;
  v_ref_code text;
  v_ref_account public.affiliate_accounts;
begin
  v_name := coalesce(
    nullif(new.raw_user_meta_data->>'full_name', ''),
    split_part(coalesce(new.email, ''), '@', 1)
  );
  v_seller := coalesce((new.raw_user_meta_data->>'as_seller')::boolean, false);

  insert into public.profiles (id, email, full_name, is_seller)
  values (new.id, coalesce(new.email, ''), v_name, v_seller)
  on conflict (id) do update set
    email = excluded.email,
    full_name = coalesce(nullif(excluded.full_name, ''), public.profiles.full_name);

  if v_seller then
    insert into public.seller_profiles (user_id, display_name)
    values (new.id, v_name)
    on conflict (user_id) do nothing;
  end if;

  -- Bind exclusive varshinisprabhu affiliate account when she registers
  if split_part(lower(coalesce(new.email, '')), '@', 1) = 'varshinisprabhu'
     or regexp_replace(lower(v_name), '[^a-z0-9]', '', 'g') = 'varshinisprabhu' then
    update public.affiliate_accounts
    set user_id = new.id,
        display_name = coalesce(nullif(v_name, ''), display_name),
        contact_email = coalesce(nullif(new.email, ''), contact_email),
        updated_at = now()
    where lower(code) = 'varshinisprabhu'
      and user_id is null;
  end if;

  -- Attribute referral_code passed at sign-up even if email confirmation happens later
  v_ref_code := nullif(trim(coalesce(new.raw_user_meta_data->>'referral_code', '')), '');
  if v_ref_code is not null then
    select * into v_ref_account
    from public.affiliate_accounts
    where lower(code) = lower(v_ref_code)
      and status = 'active'
      and user_id is distinct from new.id
    limit 1;

    if found then
      insert into public.affiliate_referrals (affiliate_id, referred_user_id, code)
      values (v_ref_account.id, new.id, v_ref_account.code)
      on conflict (referred_user_id) do nothing;

      if found then
        update public.affiliate_accounts
        set total_signups = total_signups + 1
        where id = v_ref_account.id;
      end if;
    end if;
  end if;

  return new;
end;
$$;

-- 4. Guard signup attribution so only newly registered accounts are attributed
create or replace function public.affiliate_attribute_signup(p_code text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles;
  v_account public.affiliate_accounts;
begin
  if v_uid is null then raise exception 'Sign in first.'; end if;
  if p_code is null or trim(p_code) = '' then return null; end if;

  select * into v_profile from public.profiles where id = v_uid;
  if not found then return null; end if;
  -- Only attribute accounts registered within the last 24 hours
  if v_profile.created_at < now() - interval '24 hours' then
    return null;
  end if;

  select * into v_account
  from public.affiliate_accounts
  where lower(code) = lower(trim(p_code)) and status = 'active';

  if not found then return null; end if;
  if v_account.user_id = v_uid then return null; end if;

  insert into public.affiliate_referrals (affiliate_id, referred_user_id, code)
  values (v_account.id, v_uid, v_account.code)
  on conflict (referred_user_id) do nothing;

  if found then
    update public.affiliate_accounts
    set total_signups = total_signups + 1
    where id = v_account.id;
  end if;

  return v_account.id;
end;
$$;

-- 5. Shared commission processor: supports seller referrals (% of platform fee) and buyer referrals
create or replace function public.process_affiliate_commission_for_order(p_order public.orders)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_affiliate_id uuid;
  v_pct numeric;
  v_basis text;
  v_ref_type text;
  v_referred_uid uuid;
  v_seller_tier text := 'normal';
  v_platform_fee integer;
  v_days integer := 7;
  v_amount integer := 0;
  v_eligible timestamptz;
begin
  if p_order.id is null or p_order.payment_status <> 'paid' then return; end if;
  if exists (select 1 from public.affiliate_commissions where order_id = p_order.id) then return; end if;

  -- Priority 1: Seller referral (referred user registered via link, posted item, and item sold)
  select r.affiliate_id, a.commission_pct, a.commission_basis
  into v_affiliate_id, v_pct, v_basis
  from public.affiliate_referrals r
  join public.affiliate_accounts a on a.id = r.affiliate_id
  where r.referred_user_id = p_order.seller_id
    and r.referred_user_id <> p_order.buyer_id
    and a.status = 'active'
    and a.referral_mode in ('seller', 'both')
  limit 1;

  if v_affiliate_id is not null then
    v_ref_type := 'seller';
    v_referred_uid := p_order.seller_id;

    if v_basis = 'platform_fee' then
      select s.platform_commission_paise into v_platform_fee
      from public.seller_settlements s
      where s.order_id = p_order.id
      limit 1;

      if v_platform_fee is null then
        select coalesce(seller_tier, 'normal') into v_seller_tier
        from public.profiles where id = p_order.seller_id;
        v_platform_fee := public.platform_fee_paise(p_order.subtotal_paise, v_seller_tier);
      end if;

      v_amount := floor(coalesce(v_platform_fee, 0)::numeric * v_pct / 100.0)::integer;
    else
      v_amount := floor(p_order.subtotal_paise::numeric * v_pct / 100.0)::integer;
    end if;
  else
    -- Priority 2: Buyer referral (legacy buyer-side affiliates)
    select r.affiliate_id, a.commission_pct, a.commission_basis
    into v_affiliate_id, v_pct, v_basis
    from public.affiliate_referrals r
    join public.affiliate_accounts a on a.id = r.affiliate_id
    where r.referred_user_id = p_order.buyer_id
      and r.referred_user_id <> p_order.seller_id
      and a.status = 'active'
      and a.referral_mode in ('buyer', 'both')
    limit 1;

    if v_affiliate_id is null then return; end if;

    v_ref_type := 'buyer';
    v_referred_uid := p_order.buyer_id;
    v_platform_fee := null;
    v_amount := floor(p_order.subtotal_paise::numeric * v_pct / 100.0)::integer;
  end if;

  if v_amount <= 0 then return; end if;

  select coalesce((value #>> '{}')::int, 7) into v_days
  from public.platform_settings where key = 'return_window_days';
  v_days := greatest(0, least(90, coalesce(v_days, 7)));

  v_eligible := case
    when p_order.status = 'delivered' then now() + make_interval(days => v_days)
    else null
  end;

  insert into public.affiliate_commissions
    (affiliate_id, order_id, referred_user_id, order_subtotal_paise, platform_commission_paise,
     commission_pct, amount_paise, referral_type, return_window_days, eligible_at)
  values
    (v_affiliate_id, p_order.id, v_referred_uid, p_order.subtotal_paise, v_platform_fee,
     v_pct, v_amount, v_ref_type, v_days, v_eligible)
  on conflict (order_id) do nothing;

  if found then
    update public.affiliate_accounts
    set total_orders = total_orders + 1,
        total_earned_paise = total_earned_paise + v_amount
    where id = v_affiliate_id;

    update public.affiliate_referrals
    set converted_at = coalesce(converted_at, now())
    where referred_user_id = v_referred_uid;
  end if;
end;
$$;

create or replace function public.affiliate_credit_order()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.payment_status <> 'paid' then return new; end if;
  if tg_op = 'UPDATE' and old.payment_status = 'paid' then return new; end if;
  perform public.process_affiliate_commission_for_order(new);
  return new;
end;
$$;

create or replace function public.credit_affiliate_for_order(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order public.orders;
begin
  select * into v_order from public.orders where id = p_order_id;
  if found then
    perform public.process_affiliate_commission_for_order(v_order);
  end if;
end;
$$;

revoke all on function public.process_affiliate_commission_for_order(public.orders) from public;
revoke all on function public.credit_affiliate_for_order(uuid) from public;

-- 6. Restrict personal affiliate applications & dashboard exclusively to varshinisprabhu
create or replace function public.affiliate_apply(p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles;
  v_account public.affiliate_accounts;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;

  select * into v_profile from public.profiles where id = v_uid;
  if not found or v_profile.is_blocked then
    raise exception 'Account unavailable.';
  end if;

  if split_part(lower(coalesce(v_profile.email, '')), '@', 1) <> 'varshinisprabhu'
     and not exists (
       select 1 from public.affiliate_accounts
       where user_id = v_uid and lower(code) = 'varshinisprabhu'
     ) then
    raise exception 'Affiliate program is invite-only.';
  end if;

  update public.affiliate_accounts
  set user_id = v_uid,
      display_name = coalesce(nullif(v_profile.full_name, ''), display_name),
      contact_email = coalesce(nullif(v_profile.email, ''), contact_email),
      updated_at = now()
  where lower(code) = 'varshinisprabhu'
  returning * into v_account;

  return jsonb_build_object(
    'account', to_jsonb(v_account),
    'status', coalesce(v_account.status, 'active')
  );
end;
$$;

create or replace function public.affiliate_dashboard()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles;
  v_account public.affiliate_accounts;
  v_app_url text;
  v_pending integer := 0;
  v_approved integer := 0;
  v_paid integer := 0;
  v_clicks_30 integer := 0;
  v_listed_items integer := 0;
  v_recent jsonb;
  v_link text;
begin
  if v_uid is null then raise exception 'Sign in to view your affiliate dashboard.'; end if;

  select * into v_profile from public.profiles where id = v_uid;

  select * into v_account
  from public.affiliate_accounts
  where user_id = v_uid
  limit 1;

  -- Auto-bind varshinisprabhu on first dashboard load if email matches
  if not found and split_part(lower(coalesce(v_profile.email, '')), '@', 1) = 'varshinisprabhu' then
    update public.affiliate_accounts
    set user_id = v_uid,
        display_name = coalesce(nullif(v_profile.full_name, ''), display_name),
        contact_email = coalesce(nullif(v_profile.email, ''), contact_email),
        updated_at = now()
    where lower(code) = 'varshinisprabhu'
      and (user_id is null or user_id = v_uid)
    returning * into v_account;
  end if;

  -- Restrict personal dashboard strictly to varshinisprabhu
  if v_account.id is null or lower(v_account.code) <> 'varshinisprabhu' then
    return jsonb_build_object(
      'account', null,
      'status', 'restricted',
      'link', null
    );
  end if;

  select coalesce(value #>> '{}', 'https://lelam.co') into v_app_url
  from public.platform_settings where key = 'app_url';

  if v_account.status = 'active' then
    v_link := rtrim(coalesce(v_app_url, 'https://lelam.co'), '/')
      || case when v_account.referral_mode = 'seller' then '/register?ref=' else '/?ref=' end
      || v_account.code;
  else
    v_link := null;
  end if;

  select count(*)::int into v_clicks_30
  from public.affiliate_clicks
  where affiliate_id = v_account.id and created_at > now() - interval '30 days';

  select count(*)::int into v_listed_items
  from public.products p
  join public.affiliate_referrals r on r.referred_user_id = p.seller_id
  where r.affiliate_id = v_account.id
    and p.status not in ('removed', 'rejected');

  select
    coalesce(sum(amount_paise) filter (where status = 'pending'), 0)::int,
    coalesce(sum(amount_paise) filter (where status = 'approved'), 0)::int,
    coalesce(sum(amount_paise) filter (where status = 'paid'), 0)::int
  into v_pending, v_approved, v_paid
  from public.affiliate_commissions
  where affiliate_id = v_account.id;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb) into v_recent
  from (
    select c.id, c.order_id, c.referred_user_id, c.order_subtotal_paise,
           c.platform_commission_paise, c.commission_pct, c.amount_paise,
           c.referral_type, c.status, c.return_window_days, c.eligible_at,
           c.created_at, c.approved_at, c.paid_at,
           coalesce(o.order_number, '') as order_number
    from public.affiliate_commissions c
    left join public.orders o on o.id = c.order_id
    where c.affiliate_id = v_account.id
    order by c.created_at desc
    limit 30
  ) t;

  return jsonb_build_object(
    'account', to_jsonb(v_account),
    'status', v_account.status,
    'link', v_link,
    'clicks30d', v_clicks_30,
    'listedItemsCount', v_listed_items,
    'pendingPaise', v_pending,
    'availablePaise', v_approved,
    'paidPaise', v_paid,
    'recent', v_recent,
    'commissions', v_recent
  );
end;
$$;

grant execute on function public.affiliate_dashboard() to authenticated;

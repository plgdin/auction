-- Audit security & business-rule fixes:
-- 1. Drop buyer_confirm_order_payment so buyers cannot self-mark orders paid.
drop function if exists public.buyer_confirm_order_payment(uuid, text);

-- 2. Gate affiliate applications & dashboard on affiliate_accounts table/status
--    instead of a hardcoded email local part.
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
  v_seller := coalesce((new.raw_user_meta_data->>'as_seller')::boolean, true);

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

  if coalesce(new.email, '') <> '' then
    update public.affiliate_accounts
    set user_id = new.id,
        display_name = coalesce(nullif(v_name, ''), display_name),
        updated_at = now()
    where lower(contact_email) = lower(new.email)
      and user_id is null;
  end if;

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
  v_code text;
begin
  if v_uid is null then raise exception 'Sign in required.'; end if;

  select * into v_profile from public.profiles where id = v_uid;
  if not found or v_profile.is_blocked then
    raise exception 'Account unavailable.';
  end if;

  select * into v_account
  from public.affiliate_accounts
  where user_id = v_uid
     or (coalesce(v_profile.email, '') <> '' and lower(contact_email) = lower(v_profile.email) and user_id is null)
  order by created_at asc
  limit 1;

  if found then
    update public.affiliate_accounts
    set user_id = v_uid,
        display_name = coalesce(nullif(v_profile.full_name, ''), display_name),
        contact_email = coalesce(nullif(v_profile.email, ''), contact_email),
        application_note = coalesce(nullif(trim(p_note), ''), application_note),
        updated_at = now()
    where id = v_account.id
    returning * into v_account;
  else
    v_code := regexp_replace(lower(coalesce(nullif(v_profile.full_name, ''), split_part(v_profile.email, '@', 1))), '[^a-z0-9]', '', 'g');
    if length(v_code) < 4 then
      v_code := 'lelam' || substr(replace(v_uid::text, '-', ''), 1, 6);
    end if;
    v_code := left(v_code, 14) || substr(replace(gen_random_uuid()::text, '-', ''), 1, 4);

    insert into public.affiliate_accounts (
      user_id,
      display_name,
      contact_email,
      kind,
      code,
      status,
      commission_pct,
      application_note
    ) values (
      v_uid,
      coalesce(nullif(v_profile.full_name, ''), 'Member'),
      nullif(v_profile.email, ''),
      'creator',
      v_code,
      'pending',
      coalesce((select (value #>> '{}')::numeric from public.platform_settings where key = 'affiliate_commission_pct'), 1.00),
      nullif(trim(p_note), '')
    )
    returning * into v_account;
  end if;

  return jsonb_build_object(
    'account', to_jsonb(v_account),
    'status', v_account.status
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

  if not found and coalesce(v_profile.email, '') <> '' then
    update public.affiliate_accounts
    set user_id = v_uid,
        display_name = coalesce(nullif(v_profile.full_name, ''), display_name),
        updated_at = now()
    where lower(contact_email) = lower(v_profile.email)
      and user_id is null
    returning * into v_account;
  end if;

  if v_account.id is null or v_account.status in ('rejected', 'banned') then
    return jsonb_build_object(
      'account', null,
      'status', coalesce(v_account.status, 'none'),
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
    select
      c.id,
      c.order_id,
      o.order_number,
      c.referred_user_id,
      c.order_subtotal_paise,
      c.platform_commission_paise,
      c.commission_pct,
      c.amount_paise,
      c.referral_type,
      c.status,
      c.return_window_days,
      c.eligible_at,
      c.created_at,
      c.approved_at,
      c.paid_at
    from public.affiliate_commissions c
    left join public.orders o on o.id = c.order_id
    where c.affiliate_id = v_account.id
    order by c.created_at desc
    limit 25
  ) t;

  return jsonb_build_object(
    'account', to_jsonb(v_account),
    'status', v_account.status,
    'link', v_link,
    'clicks30d', v_clicks_30,
    'listedItemsCount', v_listed_items,
    'pendingPaise', v_pending,
    'approvedPaise', v_approved,
    'paidPaise', v_paid,
    'recent', v_recent
  );
end;
$$;

-- 3. Respect admin-configured auction_min_increment_paise when scheduling auctions.
create or replace function public.schedule_auction(
  p_product_id uuid,
  p_starts_at timestamptz,
  p_duration_minutes integer default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_product public.products;
  v_pct integer;
  v_duration integer;
  v_anti integer;
  v_cfg_increment integer;
  v_start_price integer;
  v_auction_id uuid;
  v_existing uuid;
begin
  if v_uid is null then raise exception 'Sign in to continue.'; end if;

  select * into v_product from public.products where id = p_product_id for update;
  if not found then raise exception 'Listing not found.'; end if;

  if v_product.seller_id <> v_uid and not public.is_admin() then
    raise exception 'You cannot schedule an auction for this listing.';
  end if;
  if v_product.status <> 'active' then
    raise exception 'Only active listings can be auctioned.';
  end if;
  if not v_product.auction_consent then
    raise exception 'Seller has not opted into auctions.';
  end if;
  if not v_product.is_unique or v_product.quantity <> 1 then
    raise exception 'Only single 1-of-1 items can be auctioned.';
  end if;

  select id into v_existing from public.auctions
  where product_id = p_product_id and status in ('scheduled', 'live');
  if v_existing is not null then
    raise exception 'This listing already has an active auction.';
  end if;

  select coalesce((value #>> '{}')::integer, 50) into v_pct
  from public.platform_settings where key = 'auction_start_pct';
  select coalesce((value #>> '{}')::integer, 45) into v_duration
  from public.platform_settings where key = 'auction_duration_minutes';
  if p_duration_minutes is not null then v_duration := p_duration_minutes; end if;
  select coalesce((value #>> '{}')::integer, 30) into v_anti
  from public.platform_settings where key = 'auction_anti_snipe_seconds';
  select coalesce((value #>> '{}')::integer, 5000) into v_cfg_increment
  from public.platform_settings where key = 'auction_min_increment_paise';

  v_start_price := public.auction_start_price_paise(v_product.asking_price_paise, v_pct);

  insert into public.auctions (
    product_id, seller_id, status, starting_price_paise, asking_price_paise,
    min_increment_paise, anti_snipe_seconds, starts_at, ends_at, original_ends_at
  ) values (
    p_product_id, v_product.seller_id, 'scheduled', v_start_price, v_product.asking_price_paise,
    greatest(public.auction_increment_paise(v_start_price), coalesce(v_cfg_increment, 5000)),
    v_anti,
    p_starts_at, p_starts_at + (v_duration || ' minutes')::interval,
    p_starts_at + (v_duration || ' minutes')::interval
  ) returning id into v_auction_id;

  update public.products set status = 'reserved' where id = p_product_id;

  insert into public.inventory_reservations (product_id, quantity, reason, reference_id, status, expires_at)
  values (p_product_id, 1, 'auction', v_auction_id, 'active', p_starts_at + (v_duration || ' minutes')::interval + interval '1 hour');

  insert into public.auction_selection_history (product_id, auction_id, selected_for)
  values (p_product_id, v_auction_id, current_date);

  perform public.log_audit('auction.scheduled', 'auction', v_auction_id::text,
    jsonb_build_object('product_id', p_product_id, 'starts_at', p_starts_at));

  return v_auction_id;
end;
$$;

-- 4. Atomic batch update for platform_settings (replaces per-key loop).
create or replace function public.admin_update_settings(p_settings jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_key text;
  v_value jsonb;
  v_allowed_keys constant text[] := array[
    'auction_engine_enabled',
    'auction_daily_count',
    'auction_duration_minutes',
    'auction_min_increment_paise',
    'auction_anti_snipe_seconds',
    'auction_anti_snipe_trigger_seconds',
    'auction_payment_deadline_minutes',
    'offer_validity_hours',
    'offer_checkout_hours',
    'seller_auto_approve',
    'shipping_fee_paise',
    'free_shipping_threshold_paise',
    'platform_commission_pct',
    'bid_rate_limit_per_minute',
    'affiliate_commission_pct',
    'return_window_days'
  ];
begin
  if not public.is_admin() then
    raise exception 'Administrator access required';
  end if;

  if p_settings is null or jsonb_typeof(p_settings) <> 'object' then
    raise exception 'Settings payload must be a JSON object';
  end if;

  for v_key, v_value in select * from jsonb_each(p_settings) loop
    if not (v_key = any(v_allowed_keys)) then
      raise exception 'Unknown setting key: %', v_key;
    end if;

    insert into public.platform_settings (key, value, updated_at)
    values (v_key, v_value, now())
    on conflict (key) do update
      set value = excluded.value, updated_at = now();
  end loop;

  perform public.log_audit(
    'settings.updated', 'platform_setting', 'batch', p_settings
  );
end;
$$;

revoke all on function public.admin_update_settings(jsonb) from public;
grant execute on function public.admin_update_settings(jsonb) to authenticated;

-- Atomic batch settings update RPC and admin notification on new product reports.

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

create or replace function public.notify_admins_on_product_report()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin record;
begin
  for v_admin in
    select id from public.profiles where role = 'admin' and not is_blocked
  loop
    perform public.notify_user(
      v_admin.id,
      'report_created',
      'New listing report',
      format('A buyer reported a listing: %s.', new.reason),
      jsonb_build_object('href', '/admin?tab=reports')
    );
  end loop;

  return new;
end;
$$;

drop trigger if exists trg_notify_admins_on_product_report on public.product_reports;
create trigger trg_notify_admins_on_product_report
  after insert on public.product_reports
  for each row execute function public.notify_admins_on_product_report();

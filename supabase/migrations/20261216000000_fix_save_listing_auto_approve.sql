-- Fix save_listing reading platform_settings.key = 'platform' (non-existent),
-- which turned v_auto into NULL and forced every non-admin listing into 'pending'.
-- Also add seller_set_listing_status so pause/resume/remove persist server-side,
-- and unstick previously submitted unmoderated 'pending' listings when auto-approve is on.

create or replace function public.save_listing(
  p_payload jsonb,
  p_images text[] default '{}'
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid := nullif(p_payload->>'id', '')::uuid;
  v_seller uuid;
  v_category integer;
  v_auto boolean := true;
  v_slug text;
  v_title text := trim(coalesce(p_payload->>'title', ''));
  v_description text := trim(coalesce(p_payload->>'description', ''));
  v_price integer := coalesce((p_payload->>'asking_price_paise')::integer, 0);
  v_quantity integer := greatest(1, coalesce((p_payload->>'quantity')::integer, 1));
  v_condition text := lower(replace(coalesce(p_payload->>'condition', 'good'), ' ', '_'));
  v_status text;
begin
  if v_uid is null then raise exception 'Sign in required'; end if;

  select id into v_seller from public.profiles where id = v_uid and is_blocked = false;
  if v_seller is null then raise exception 'Account is blocked or does not exist'; end if;

  if length(v_title) < 3 then raise exception 'Title must be at least 3 characters'; end if;
  if v_description = '' then raise exception 'Add a description'; end if;
  if v_price <= 0 then raise exception 'Price must be greater than zero'; end if;
  if coalesce(array_length(p_images, 1), 0) = 0 then
    raise exception 'Add at least one photo';
  end if;
  if v_condition not in ('new', 'like_new', 'good', 'fair') then
    v_condition := 'good';
  end if;

  select coalesce((value #>> '{}')::boolean, true) into v_auto
  from public.platform_settings
  where key = 'seller_auto_approve'
  limit 1;
  v_auto := coalesce(v_auto, true);

  select id into v_category from public.categories
  where lower(name) = lower(coalesce(p_payload->>'category', 'Other')) limit 1;
  if v_category is null then
    select id into v_category from public.categories where slug = 'other' or id = 1 limit 1;
  end if;

  v_status := case when v_auto then 'active' else 'pending' end;

  if v_id is null then
    v_slug := trim(both '-' from regexp_replace(lower(v_title), '[^a-z0-9]+', '-', 'g'))
      || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);

    insert into public.products (
      seller_id, category_id, subcategory, title, slug, description, brand, condition,
      asking_price_paise, size, quantity, is_unique, location,
      shipping_fee_paise, status, allow_offers, auction_consent, published_at,
      measurements, flaws, has_flaws, gender, fit, country_of_origin,
      weight_grams, length_cm, width_cm, height_cm
    )
    values (
      v_uid, v_category, nullif(p_payload->>'subcategory', ''), v_title, v_slug, v_description,
      nullif(p_payload->>'brand', ''), v_condition, v_price,
      nullif(p_payload->>'size', ''), v_quantity, v_quantity = 1,
      coalesce(nullif(p_payload->>'location', ''), 'Trivandrum, Kerala'),
      greatest(0, coalesce((p_payload->>'shipping_fee_paise')::integer, 4900)),
      v_status,
      coalesce((p_payload->>'allow_offers')::boolean, true),
      coalesce((p_payload->>'auction_consent')::boolean, false),
      case when v_auto then now() else null end,
      coalesce(p_payload->'measurements', '{}'::jsonb),
      coalesce(p_payload->'flaws', '[]'::jsonb),
      coalesce((p_payload->>'has_flaws')::boolean, false),
      nullif(p_payload->>'gender', ''),
      nullif(p_payload->>'fit', ''),
      nullif(p_payload->>'country_of_origin', ''),
      coalesce((p_payload->>'weight_grams')::integer, 500),
      coalesce((p_payload->>'length_cm')::numeric, 25),
      coalesce((p_payload->>'width_cm')::numeric, 20),
      coalesce((p_payload->>'height_cm')::numeric, 5)
    )
    returning id into v_id;
  else
    update public.products
    set
      category_id = v_category,
      subcategory = nullif(p_payload->>'subcategory', ''),
      title = v_title,
      description = v_description,
      brand = nullif(p_payload->>'brand', ''),
      condition = v_condition,
      asking_price_paise = v_price,
      size = nullif(p_payload->>'size', ''),
      quantity = v_quantity,
      is_unique = (v_quantity = 1),
      location = coalesce(nullif(p_payload->>'location', ''), location),
      shipping_fee_paise = greatest(0, coalesce((p_payload->>'shipping_fee_paise')::integer, shipping_fee_paise)),
      status = case when status = 'pending' and v_auto then 'active' else status end,
      published_at = case when status = 'pending' and v_auto then coalesce(published_at, now()) else published_at end,
      allow_offers = coalesce((p_payload->>'allow_offers')::boolean, allow_offers),
      auction_consent = coalesce((p_payload->>'auction_consent')::boolean, auction_consent),
      measurements = coalesce(p_payload->'measurements', measurements),
      flaws = coalesce(p_payload->'flaws', flaws),
      has_flaws = coalesce((p_payload->>'has_flaws')::boolean, has_flaws),
      gender = coalesce(nullif(p_payload->>'gender', ''), gender),
      fit = coalesce(nullif(p_payload->>'fit', ''), fit),
      country_of_origin = coalesce(nullif(p_payload->>'country_of_origin', ''), country_of_origin),
      weight_grams = coalesce((p_payload->>'weight_grams')::integer, weight_grams),
      length_cm = coalesce((p_payload->>'length_cm')::numeric, length_cm),
      width_cm = coalesce((p_payload->>'width_cm')::numeric, width_cm),
      height_cm = coalesce((p_payload->>'height_cm')::numeric, height_cm),
      updated_at = now()
    where id = v_id and (seller_id = v_uid or public.is_admin());

    if not found then raise exception 'Listing not found or access denied'; end if;
    delete from public.product_images where product_id = v_id;
  end if;

  insert into public.product_images (product_id, url, sort_order)
  select v_id, u, ord::integer - 1
  from unnest(p_images) with ordinality as t(u, ord);

  return v_id;
end;
$$;

revoke all on function public.save_listing(jsonb, text[]) from public;
grant execute on function public.save_listing(jsonb, text[]) to authenticated;

create or replace function public.seller_set_listing_status(
  p_product_id uuid,
  p_status text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_product public.products;
  v_auto boolean := true;
begin
  if v_uid is null then raise exception 'Sign in required'; end if;
  if p_status not in ('active', 'draft', 'removed') then
    raise exception 'Invalid listing status';
  end if;

  select * into v_product from public.products where id = p_product_id for update;
  if not found then raise exception 'Listing not found'; end if;

  if v_product.seller_id <> v_uid and not public.is_admin() then
    raise exception 'Not your listing';
  end if;

  if v_product.status in ('reserved', 'sold', 'rejected') then
    raise exception 'This listing cannot change status right now';
  end if;

  if p_status = 'active' and v_product.status = 'pending' and not public.is_admin() then
    select coalesce((value #>> '{}')::boolean, true) into v_auto
    from public.platform_settings
    where key = 'seller_auto_approve'
    limit 1;
    if not coalesce(v_auto, true) then
      raise exception 'Listing is waiting on admin review';
    end if;
  end if;

  update public.products
  set status = p_status,
      published_at = case when p_status = 'active' then coalesce(published_at, now()) else published_at end,
      updated_at = now()
  where id = p_product_id;
end;
$$;

revoke all on function public.seller_set_listing_status(uuid, text) from public;
grant execute on function public.seller_set_listing_status(uuid, text) to authenticated;

-- Publish previously submitted unmoderated 'pending' user listings if auto-approve is enabled.
do $$
declare
  v_auto boolean := true;
begin
  select coalesce((value #>> '{}')::boolean, true) into v_auto
  from public.platform_settings
  where key = 'seller_auto_approve'
  limit 1;
  v_auto := coalesce(v_auto, true);

  if v_auto then
    update public.products
    set status = 'active',
        published_at = coalesce(published_at, now()),
        updated_at = now()
    where status = 'pending'
      and moderation_note is null
      and published_at is null;
  end if;
end $$;

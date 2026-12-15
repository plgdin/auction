-- Remove the hardcoded demo catalog products seeded by 20260108000000_vinted_taxonomy_and_catalog.sql.
-- Rows already referenced by an order or auction are marked 'removed' to preserve history;
-- unreferenced seed rows are deleted outright.

delete from public.products
where slug like 'prod-%'
  and not exists (select 1 from public.order_items oi where oi.product_id = products.id)
  and not exists (select 1 from public.auctions a where a.product_id = products.id);

update public.products
set status = 'removed',
    updated_at = now()
where slug like 'prod-%'
  and status <> 'removed';

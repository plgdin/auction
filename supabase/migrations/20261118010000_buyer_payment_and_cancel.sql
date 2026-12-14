-- 20261118010000_buyer_payment_and_cancel.sql
-- Allow authenticated buyers to cancel eligible orders with reason.
-- Order payment confirmation is restricted to service_role RPCs
-- (confirm_order_payment / confirm_checkout_group_payment).

-- BUYER CANCEL ORDER WITH REASON
create or replace function public.buyer_cancel_order(
  p_order_id uuid,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_order public.orders;
  v_shipment public.shipments;
begin
  if v_uid is null then raise exception 'Sign in required'; end if;

  select * into v_order from public.orders
  where id = p_order_id and buyer_id = v_uid
  for update;

  if not found then raise exception 'Order not found'; end if;

  if v_order.source = 'auction' then
    raise exception 'Auction wins cannot be cancelled';
  end if;

  if v_order.status in ('shipped', 'delivered', 'cancelled', 'expired', 'returned') then
    raise exception 'This order can no longer be cancelled';
  end if;

  select * into v_shipment from public.shipments where order_id = p_order_id;
  if found and v_shipment.status in ('picked_up', 'in_transit', 'out_for_delivery', 'delivered') then
    raise exception 'Parcel is already picked up. Cannot cancel.';
  end if;

  update public.orders
  set status = 'cancelled',
      cancelled_at = now(),
      payment_status = case when payment_status = 'paid' then 'refunded' else payment_status end,
      notes = coalesce(p_reason, notes)
  where id = p_order_id;

  -- Release product stock back to active
  update public.products p
  set status = 'active',
      quantity = case when p.quantity = 0 then 1 else p.quantity + oi.quantity end
  from public.order_items oi
  where oi.order_id = p_order_id and oi.product_id = p.id;
end;
$$;

revoke all on function public.buyer_cancel_order(uuid, text) from public;
grant execute on function public.buyer_cancel_order(uuid, text) to authenticated;


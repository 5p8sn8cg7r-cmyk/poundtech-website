create or replace function public.get_order_purchase_value(
  p_order_number text,
  p_checkout_token uuid
)
returns numeric
language sql
stable
security definer
set search_path = ''
as $function$
  select amount
  from (
    select o.total as amount, 1 as priority
    from public.orders o
    where o.order_number = p_order_number
      and o.checkout_token = p_checkout_token
      and o.payment_status = 'Paid'

    union all

    select po.price as amount, 2 as priority
    from public.preowned_orders po
    where po.order_number = p_order_number
      and po.checkout_token = p_checkout_token
      and po.payment_status = 'Paid'
  ) paid_order
  order by priority
  limit 1;
$function$;

revoke all on function public.get_order_purchase_value(text, uuid) from public;
grant execute on function public.get_order_purchase_value(text, uuid) to anon, authenticated;

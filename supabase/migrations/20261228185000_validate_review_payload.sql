create or replace function public.submit_order_reviews(p_token text,p_reviews jsonb,p_consent boolean)
returns jsonb language plpgsql security definer set search_path=public,extensions as $$
declare
 v_invite public.review_invites%rowtype;
 v_order public.orders%rowtype;
 v_expected integer;
 v_submitted integer;
 v_name text;
 v_inserted integer;
begin
 if p_token is null or length(p_token)<40 or length(p_token)>200 then
  return jsonb_build_object('success',false,'message','Invalid review link.');
 end if;
 if p_consent is distinct from true then
  return jsonb_build_object('success',false,'message','Please confirm your publishing consent.');
 end if;
 if p_reviews is null or jsonb_typeof(p_reviews) is distinct from 'array' then
  return jsonb_build_object('success',false,'message','Please provide your product reviews.');
 end if;
 if jsonb_array_length(p_reviews)=0 then
  return jsonb_build_object('success',false,'message','Please review each item in your order.');
 end if;

 select * into v_invite from public.review_invites
 where token_hash=encode(extensions.digest(p_token,'sha256'),'hex') for update;
 if not found or v_invite.used_at is not null or v_invite.expires_at<=now() then
  return jsonb_build_object('success',false,'message','This review link has expired or has already been used.');
 end if;
 select * into v_order from public.orders where id=v_invite.order_id;
 if not found or v_order.payment_status<>'Paid' then
  return jsonb_build_object('success',false,'message','This order is not eligible for a review.');
 end if;

 select count(distinct product_id)::integer into v_expected from public.order_items where order_id=v_order.id;
 v_submitted:=jsonb_array_length(p_reviews);
 if v_expected<>v_submitted or
    (select count(distinct value->>'product_id') from jsonb_array_elements(p_reviews))<>v_submitted then
  return jsonb_build_object('success',false,'message','Please submit exactly one review for every product in this order.');
 end if;
 if exists(select 1 from jsonb_array_elements(p_reviews) x
   where coalesce(x->>'product_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or coalesce(x->>'rating','') !~ '^[1-5]$'
      or length(btrim(coalesce(x->>'body',''))) not between 1 and 3000) then
  return jsonb_build_object('success',false,'message','Each product needs a 1–5 star rating and a comment of up to 3,000 characters.');
 end if;
 if exists(select 1 from jsonb_array_elements(p_reviews) x
   where not exists(select 1 from public.order_items oi
    where oi.order_id=v_order.id and oi.product_id=(x->>'product_id')::uuid)) then
  return jsonb_build_object('success',false,'message','A product was not part of this order.');
 end if;

 v_name:=split_part(btrim(coalesce(v_order.customer_name,'Customer')),' ',1);
 if position(' ' in btrim(coalesce(v_order.customer_name,'')))>0 then
  v_name:=v_name||' '||upper(left(split_part(btrim(v_order.customer_name),' ',2),1))||'.';
 end if;
 insert into public.reviews(product_id,order_id,reviewer_name,rating,body,source,status,consent_confirmed,review_token_id)
 select (x->>'product_id')::uuid,v_order.id,v_name,(x->>'rating')::integer,btrim(x->>'body'),
  'verified_purchase','pending',true,v_invite.id
 from jsonb_array_elements(p_reviews) x;
 get diagnostics v_inserted=row_count;
 update public.review_invites set used_at=now() where id=v_invite.id;
 return jsonb_build_object('success',true,'submitted',v_inserted,'message','Thank you. Your reviews are awaiting moderation.');
end; $$;

create extension if not exists pgcrypto with schema extensions;
create table public.reviews (
 id uuid primary key default gen_random_uuid(),
 product_id uuid references public.products(id) on delete set null,
 order_id bigint references public.orders(id) on delete set null,
 reviewer_name text not null check(char_length(btrim(reviewer_name)) between 2 and 80),
 rating integer not null check(rating between 1 and 5),
 body text not null check(char_length(btrim(body)) between 1 and 3000),
 source text not null check(source in ('verified_purchase','whatsapp','facebook','email')),
 status text not null default 'pending' check(status in ('pending','approved','rejected')),
 created_at timestamptz not null default now(),
 received_at timestamptz,
 consent_confirmed boolean not null default false,
 review_token_id uuid,
 constraint reviews_order_product_unique unique(order_id,product_id)
);
create table public.review_invites (
 id uuid primary key default gen_random_uuid(),
 order_id bigint not null unique references public.orders(id) on delete cascade,
 token_hash text not null unique,
 expires_at timestamptz not null,
 sent_at timestamptz,
 used_at timestamptz,
 created_at timestamptz not null default now()
);
alter table public.reviews add constraint reviews_review_token_fk foreign key(review_token_id) references public.review_invites(id) on delete set null;
create index reviews_approved_product_created_idx on public.reviews(product_id,created_at desc) where status='approved';
create index reviews_approved_store_created_idx on public.reviews(created_at desc) where status='approved' and product_id is null;
create index reviews_pending_created_idx on public.reviews(created_at desc) where status='pending';
create index review_invites_expiry_idx on public.review_invites(expires_at) where used_at is null;
alter table public.reviews enable row level security;
alter table public.review_invites enable row level security;
revoke all on public.reviews from anon,authenticated;
grant select on public.reviews to anon,authenticated;
grant insert,update,delete on public.reviews to authenticated;
revoke all on public.review_invites from public,anon,authenticated;
create policy "Public can read approved reviews" on public.reviews for select to anon,authenticated using(status='approved' or (select public.is_admin()));
create policy "Admins can insert reviews" on public.reviews for insert to authenticated with check((select public.is_admin()) and consent_confirmed=true);
create policy "Admins can update reviews" on public.reviews for update to authenticated using((select public.is_admin())) with check((select public.is_admin()));
create policy "Admins can delete reviews" on public.reviews for delete to authenticated using((select public.is_admin()));

create or replace function public.get_review_invite_details(p_token text)
returns jsonb language plpgsql security definer set search_path=public,extensions as $$
declare v_invite public.review_invites%rowtype; v_order public.orders%rowtype; v_items jsonb; v_name text;
begin
 if p_token is null or length(p_token)<40 or length(p_token)>200 then return jsonb_build_object('success',false,'message','This review link is invalid.'); end if;
 select * into v_invite from public.review_invites where token_hash=encode(extensions.digest(p_token,'sha256'),'hex') for update;
 if not found or v_invite.used_at is not null or v_invite.expires_at<=now() then return jsonb_build_object('success',false,'message','This review link has expired or has already been used.'); end if;
 select * into v_order from public.orders where id=v_invite.order_id;
 if not found or v_order.payment_status<>'Paid' then return jsonb_build_object('success',false,'message','This order is not eligible for a review.'); end if;
 v_name:=split_part(btrim(coalesce(v_order.customer_name,'Customer')),' ',1);
 if position(' ' in btrim(coalesce(v_order.customer_name,'')))>0 then v_name:=v_name||' '||upper(left(split_part(btrim(v_order.customer_name),' ',2),1))||'.'; end if;
 select coalesce(jsonb_agg(jsonb_build_object('product_id',x.product_id,'product_name',x.product_name,'quantity',x.quantity) order by x.product_name),'[]'::jsonb) into v_items
 from (select oi.product_id,max(oi.product_name) product_name,sum(oi.quantity)::integer quantity from public.order_items oi where oi.order_id=v_order.id group by oi.product_id) x;
 return jsonb_build_object('success',true,'reviewer_name',v_name,'items',v_items,'expires_at',v_invite.expires_at);
end; $$;

create or replace function public.submit_order_reviews(p_token text,p_reviews jsonb,p_consent boolean)
returns jsonb language plpgsql security definer set search_path=public,extensions as $$
declare v_invite public.review_invites%rowtype; v_order public.orders%rowtype; v_expected integer; v_submitted integer; v_name text; v_item jsonb; v_product uuid; v_rating integer; v_body text; v_inserted integer:=0;
begin
 if p_token is null or length(p_token)<40 or length(p_token)>200 then return jsonb_build_object('success',false,'message','Invalid review link.'); end if;
 if p_consent is distinct from true then return jsonb_build_object('success',false,'message','Please confirm your publishing consent.'); end if;
 if jsonb_typeof(p_reviews)<>'array' or jsonb_array_length(p_reviews)=0 then return jsonb_build_object('success',false,'message','Please review each item in your order.'); end if;
 select * into v_invite from public.review_invites where token_hash=encode(extensions.digest(p_token,'sha256'),'hex') for update;
 if not found or v_invite.used_at is not null or v_invite.expires_at<=now() then return jsonb_build_object('success',false,'message','This review link has expired or has already been used.'); end if;
 select * into v_order from public.orders where id=v_invite.order_id;
 if not found or v_order.payment_status<>'Paid' then return jsonb_build_object('success',false,'message','This order is not eligible for a review.'); end if;
 select count(distinct product_id)::integer into v_expected from public.order_items where order_id=v_order.id;
 v_submitted:=jsonb_array_length(p_reviews);
 if v_expected<>v_submitted or (select count(distinct value->>'product_id') from jsonb_array_elements(p_reviews))<>v_submitted then return jsonb_build_object('success',false,'message','Please submit one review for every product in this order.'); end if;
 v_name:=split_part(btrim(coalesce(v_order.customer_name,'Customer')),' ',1);
 if position(' ' in btrim(coalesce(v_order.customer_name,'')))>0 then v_name:=v_name||' '||upper(left(split_part(btrim(v_order.customer_name),' ',2),1))||'.'; end if;
 for v_item in select value from jsonb_array_elements(p_reviews) loop
  begin v_product:=(v_item->>'product_id')::uuid; v_rating:=(v_item->>'rating')::integer;
  exception when others then return jsonb_build_object('success',false,'message','A product rating is invalid.'); end;
  v_body:=btrim(coalesce(v_item->>'body',''));
  if v_rating<1 or v_rating>5 or length(v_body)<1 or length(v_body)>3000 then return jsonb_build_object('success',false,'message','Each item needs a 1–5 star rating and a comment.'); end if;
  if not exists(select 1 from public.order_items where order_id=v_order.id and product_id=v_product) then return jsonb_build_object('success',false,'message','A product was not part of this order.'); end if;
  insert into public.reviews(product_id,order_id,reviewer_name,rating,body,source,status,consent_confirmed,review_token_id) values(v_product,v_order.id,v_name,v_rating,v_body,'verified_purchase','pending',true,v_invite.id);
  v_inserted:=v_inserted+1;
 end loop;
 update public.review_invites set used_at=now() where id=v_invite.id;
 return jsonb_build_object('success',true,'submitted',v_inserted,'message','Thank you. Your reviews are awaiting moderation.');
end; $$;

revoke all on function public.get_review_invite_details(text) from public;
revoke all on function public.submit_order_reviews(text,jsonb,boolean) from public;
grant execute on function public.get_review_invite_details(text) to anon,authenticated;
grant execute on function public.submit_order_reviews(text,jsonb,boolean) to anon,authenticated;

drop policy if exists "Public can read product reviews" on public.product_reviews;
revoke all on public.product_reviews from public,anon,authenticated;
revoke all on function public.submit_product_review(text,text,uuid,text,integer,text) from public,anon,authenticated;

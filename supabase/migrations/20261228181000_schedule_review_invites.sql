select vault.create_secret(encode(extensions.gen_random_bytes(32),'hex'),'poundtech_review_automation_token','Internal auth token for scheduled review invitation automation')
where not exists(select 1 from vault.secrets where name='poundtech_review_automation_token');

create or replace function public.get_review_automation_token()
returns text language sql security definer set search_path='' as $$
 select decrypted_secret from vault.decrypted_secrets where name='poundtech_review_automation_token' limit 1
$$;
revoke all on function public.get_review_automation_token() from public,anon,authenticated;
grant execute on function public.get_review_automation_token() to service_role;

create or replace function public.dispatch_poundtech_review_automation()
returns bigint language plpgsql security definer set search_path='' as $$
declare v_token text; v_request_id bigint;
begin
 select decrypted_secret into v_token from vault.decrypted_secrets where name='poundtech_review_automation_token' limit 1;
 if v_token is null or v_token='' then raise warning 'Review automation token is not configured'; return null; end if;
 select net.http_post(url:='https://uezacbssvvvtlosnaroh.supabase.co/functions/v1/review-automation',
  headers:=jsonb_build_object('Content-Type','application/json','x-review-token',v_token),body:='{}'::jsonb,timeout_milliseconds:=15000) into v_request_id;
 return v_request_id;
end; $$;
revoke all on function public.dispatch_poundtech_review_automation() from public,anon,authenticated;

drop policy if exists "Admins can insert reviews" on public.reviews;
create policy "Admins can insert reviews" on public.reviews for insert to authenticated
 with check((select public.is_admin()) and consent_confirmed=true);

select cron.unschedule(jobid) from cron.job where jobname='poundtech-review-invitations-every-6-hours';
select cron.schedule('poundtech-review-invitations-every-6-hours','0 */6 * * *','select public.dispatch_poundtech_review_automation();');

select cron.unschedule(jobid) from cron.job where jobname='poundtech-review-invitations-every-6-hours';
select cron.schedule('poundtech-review-invitations-hourly','0 * * * *','select public.dispatch_poundtech_review_automation();');

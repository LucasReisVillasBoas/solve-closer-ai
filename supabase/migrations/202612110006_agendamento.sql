begin;
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

create function public.solve_mesa_schedule_v1(p_url text,p_secret text)
returns boolean language plpgsql security definer set search_path='' as $$
declare stored uuid; existing bigint;
  work text := $command$
    select net.http_post(
      url := 'https://intxefwzjkhysxoargll.supabase.co/functions/v1/solve-mirror-worker',
      headers := jsonb_build_object('Authorization','Bearer '||(
        select decrypted_secret from vault.decrypted_secrets where name='solve-mirror-worker-runtime'
      )), body := '{}'::jsonb, timeout_milliseconds := 55000
    );
  $command$;
begin
  if p_url is distinct from 'https://intxefwzjkhysxoargll.supabase.co/functions/v1/solve-mirror-worker'
    or p_secret is null or length(p_secret)<32 then raise exception 'Invalid Solve schedule'; end if;
  perform pg_catalog.pg_advisory_xact_lock(917312643);
  select id into stored from vault.secrets where name='solve-mirror-worker-runtime';
  if stored is null then
    perform vault.create_secret(p_secret,'solve-mirror-worker-runtime');
  else
    perform vault.update_secret(stored,p_secret);
  end if;
  select jobid into existing from cron.job where jobname='solve-mesa-mirror';
  if existing is null then
    perform cron.schedule('solve-mesa-mirror','*/5 * * * *',work);
  else
    perform cron.alter_job(existing,schedule:='*/5 * * * *',command:=work,active:=true);
  end if;
  return true;
end $$;
revoke all on function public.solve_mesa_schedule_v1(text,text) from public,anon,authenticated;
grant execute on function public.solve_mesa_schedule_v1(text,text) to service_role;
commit;

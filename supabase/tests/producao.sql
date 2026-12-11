begin;
set local role service_role;
select public.solve_mesa_enroll_v1('81111111-1111-4111-8111-111111111111','82222222-2222-4222-8222-222222222222');
select public.solve_mesa_enroll_v1('81111111-1111-4111-8111-111111111111','82222222-2222-4222-8222-222222222222');
select public.solve_mesa_schedule_v1('https://intxefwzjkhysxoargll.supabase.co/functions/v1/solve-mirror-worker',repeat('ficticio',8));
reset role;
do $$
declare count_rows integer; job_id bigint;
begin
  select count(*) into count_rows from solve_mesa_private.connections where org_id='81111111-1111-4111-8111-111111111111';
  if count_rows<>1 then raise exception 'Cadastro duplicado'; end if;
  select jobid into strict job_id from cron.job where jobname='solve-mesa-mirror';
  perform cron.alter_job(job_id,schedule:='0 * * * *',command:='select 1',active:=false);
end $$;
set local role service_role;
select public.solve_mesa_schedule_v1('https://intxefwzjkhysxoargll.supabase.co/functions/v1/solve-mirror-worker',repeat('outro-ficticio',4));
reset role;
do $$
declare job cron.job%rowtype; stored text;
begin
  select * into strict job from cron.job where jobname='solve-mesa-mirror';
  if job.schedule<>'*/5 * * * *' or not job.active or job.command not like '%net.http_post%' then raise exception 'Agenda divergente'; end if;
  if job.command like '%outro-ficticio%' then raise exception 'Segredo no comando cron'; end if;
  select decrypted_secret into strict stored from vault.decrypted_secrets where name='solve-mirror-worker-runtime';
  if stored<>repeat('outro-ficticio',4) then raise exception 'Rotacao nao aplicada'; end if;
end $$;
set local role authenticated;
do $$
begin
  begin
    perform public.solve_mesa_enroll_v1('81111111-1111-4111-8111-111111111111','82222222-2222-4222-8222-222222222222');
    raise exception 'authenticated conseguiu cadastrar conexao';
  exception when insufficient_privilege then null; end;
  begin
    perform public.solve_mesa_schedule_v1('https://intxefwzjkhysxoargll.supabase.co/functions/v1/solve-mirror-worker',repeat('ficticio',8));
    raise exception 'authenticated conseguiu alterar agendamento';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
rollback;

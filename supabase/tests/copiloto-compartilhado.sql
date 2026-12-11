begin;
do $tests$
declare
  org uuid:=gen_random_uuid(); conn uuid:=gen_random_uuid(); ver uuid:=gen_random_uuid();
  binding jsonb; arg jsonb; job jsonb; run jsonb; actual jsonb; voted jsonb; rid uuid; event_time timestamptz:=now();
begin
  if has_function_privilege('authenticated','public.solve_mesa_run_v1(uuid,uuid,text,jsonb)','execute')
     or has_function_privilege('authenticated','public.solve_mesa_run_review_v1(uuid,uuid,text,jsonb)','execute')
     or has_table_privilege('anon','solve_mesa_private.copilot_runs','select') then raise exception 'ACL'; end if;
  insert into solve_mesa_private.connections(org_id,connection_id,version,inbox_id,channel_id,secret_id)
     values(org,conn,ver,'11','22',gen_random_uuid());
  insert into solve_mesa_private.mirror_scopes(version,org_id,connection_id,inbox_id,channel_id,portal,app)
     values(ver,org,conn,'11','22','33','44');
  insert into solve_mesa_private.mirror_threads(version,thread_id,raw,row_data,activity,verified)
     values(ver,'123','{"assignedTo":"A-4"}','{"status":"OPEN"}',now(),now());
  binding:=jsonb_build_object('version',ver,'inboxId','11','channelAccountId','22','threadId','123');
  arg:=binding||jsonb_build_object('turn',repeat('a',64),'generation',repeat('b',64));
  begin
    perform public.solve_mesa_run_v1(gen_random_uuid(),conn,'begin',arg);
    raise exception 'Isolamento falhou';
  exception when insufficient_privilege then null;
  end;
  insert into solve_mesa_private.mirror_feed(org_id,connection_id,version,thread_id,kind) values(org,conn,ver,'123','history');
  if (select count(*) from solve_mesa_private.copilot_jobs where version=ver)<>0 then raise exception 'Backfill disparou modelo'; end if;
  insert into solve_mesa_private.mirror_feed(org_id,connection_id,version,thread_id,kind,message_id)
    values(org,conn,ver,'123','incoming','m1'),(org,conn,ver,'123','incoming','m2');
  if public.solve_mesa_run_v1(org,conn,'claim',binding) is not null then raise exception 'Debounce'; end if;
  update solve_mesa_private.copilot_jobs set due=now()-interval '1 second' where version=ver;
  job:=public.solve_mesa_run_v1(org,conn,'claim',binding);
  if job->>'messageId' is distinct from 'm2' or public.solve_mesa_run_v1(org,conn,'claim',binding) is not null then raise exception 'Reserva concorrente'; end if;
  rid:=(public.solve_mesa_run_v1(org,conn,'begin',arg)->>'id')::uuid;
  if (public.solve_mesa_run_v1(org,conn,'begin',arg)->>'busy')::bool is not true then raise exception 'Duplicado'; end if;
  run:=jsonb_build_object('id',rid,'draft','Resposta fictícia','plan','[]'::jsonb,'tools','[]'::jsonb,'turnMessageIds','["m1","m2"]'::jsonb);
  actual:=public.solve_mesa_run_v1(org,conn,'complete',arg||job||jsonb_build_object('id',rid,'run',run));
  if actual is distinct from run or public.solve_mesa_run_v1(org,conn,'lookup',arg) is distinct from run then raise exception 'Versão perdida'; end if;
  arg:=arg||jsonb_build_object('id',rid,'actor','closer1','vote',jsonb_build_object('operationId','v1','target','model','reaction','negative','comment','Ajustar o texto'));
  voted:=public.solve_mesa_run_v1(org,conn,'vote',arg);
  if voted#>>'{feedback,model,comment}' is distinct from 'Ajustar o texto' or public.solve_mesa_run_v1(org,conn,'vote',arg) is distinct from voted
     or public.solve_mesa_run_v1(org,conn,'review',arg||'{"actor":"closer2"}')#>'{feedback,model}' is not null then raise exception 'Avaliação'; end if;
  arg:=jsonb_set(arg,'{vote}',jsonb_build_object('operationId','v2','target','next','reaction','positive','comment',''));
  voted:=public.solve_mesa_run_review_v1(org,conn,'vote_next',arg);
  if voted#>>'{feedback,next,reaction}' is distinct from 'positive' or public.solve_mesa_run_review_v1(org,conn,'vote_next',arg) is distinct from voted then raise exception 'Próximo passo'; end if;
  if public.solve_mesa_run_review_v1(org,conn,'versions',arg)#>>'{0,feedback,model,comment}' is distinct from 'Ajustar o texto'
      or public.solve_mesa_run_review_v1(org,conn,'versions',arg||'{"actor":"closer2"}')#>'{0,feedback}' is distinct from '{}'::jsonb
      or public.solve_mesa_run_review_v1(org,conn,'versions',arg||jsonb_build_object('turn',repeat('f',64))) is distinct from '[]'::jsonb
    then raise exception 'Escopo das versões'; end if;
  begin
    perform public.solve_mesa_run_review_v1(gen_random_uuid(),conn,'versions',arg);
    raise exception 'Versões expostas a outra empresa';
  exception when insufficient_privilege then null; end;
  update solve_mesa_private.mirror_threads set row_data='{"status":"CLOSED"}' where version=ver;
  if public.solve_mesa_run_v1(org,conn,'lease',binding||job) is distinct from 'false'::jsonb then raise exception 'Reserva encerrada'; end if;
  insert into solve_mesa_private.mirror_feed(org_id,connection_id,version,thread_id,kind) values(org,conn,ver,'123','privacy');
  if exists(select 1 from solve_mesa_private.copilot_feedback where version=ver) or exists(select 1 from solve_mesa_private.copilot_runs where version=ver) then raise exception 'Derivados de privacidade'; end if;
end $tests$;
rollback;

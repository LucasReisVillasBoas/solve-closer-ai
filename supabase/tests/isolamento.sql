-- Execute com psql -v ON_ERROR_STOP=1 como postgres em um Supabase de teste após a migração.
begin;
do $test$
declare
  org uuid := gen_random_uuid();
  other_org uuid := gen_random_uuid();
  conn uuid := gen_random_uuid();
  v1 uuid;
  v2 uuid;
  old_secret uuid;
  payload jsonb := jsonb_build_object('threads','[]'::jsonb,'updatedAt',clock_timestamp(),'unavailablePreviews',0);
  procedure_name text := 'public.solve_mesa_store_v1(text,uuid,uuid,uuid,text,text,text,jsonb)';
begin
  if has_function_privilege('anon',procedure_name,'execute')
    or has_function_privilege('authenticated',procedure_name,'execute')
    or not has_function_privilege('service_role',procedure_name,'execute')
    or has_table_privilege('service_role','solve_mesa_private.connections','select')
    or has_table_privilege('authenticated','solve_mesa_private.changes','select') then
    raise exception 'Privilégios inesperados';
  end if;
  insert into solve_mesa_private.connections (org_id,connection_id) values (org,conn),(other_org,conn);
  perform set_config('solve_test.org',org::text,true);
  perform set_config('solve_test.connection',conn::text,true);
  begin
    perform public.solve_mesa_store_v1('probe',org,gen_random_uuid());
    raise exception 'Falhou o bloqueio de escopo' using errcode='XX000';
  exception when raise_exception then
    if sqlerrm <> 'Unregistered Solve connection' then raise; end if;
  end;
  if public.solve_mesa_store_v1('load',org,conn) <> 'null'::jsonb then raise exception 'Config inicial'; end if;
  v1 := (public.solve_mesa_store_v1('save',org,conn,p_token=>'ficticio-A',p_inbox=>'1',p_channel=>'2') #>> '{}')::uuid;
  select secret_id into old_secret from solve_mesa_private.connections where org_id=org and connection_id=conn;
  if (public.solve_mesa_store_v1('load',org,conn)->>'token') <> 'ficticio-A' then raise exception 'Leitura do Vault'; end if;
  if public.solve_mesa_store_v1('cache_write',org,conn,v1,'1','2',p_payload=>payload) <> 'true'::jsonb
    then raise exception 'Gravação do cache'; end if;
  if public.solve_mesa_store_v1('cache_read',org,conn,v1,'1','2') <> payload
    or public.solve_mesa_store_v1('cache_read',other_org,conn,v1,'1','2') <> 'null'::jsonb
    or public.solve_mesa_store_v1('cache_read',org,conn,v1,'1','3') <> 'null'::jsonb then raise exception 'Isolamento'; end if;
  if public.solve_mesa_store_v1('cache_clear',other_org,conn,v1,'1','2') <> 'false'::jsonb
    or public.solve_mesa_store_v1('cache_clear',org,conn,v1,'1','3') <> 'false'::jsonb
    or public.solve_mesa_store_v1('cache_read',org,conn,v1,'1','2') <> payload then raise exception 'Limpeza entre escopos'; end if;
  if public.solve_mesa_store_v1('cache_clear',org,conn,v1,'1','2') <> 'true'::jsonb then raise exception 'Limpeza'; end if;
  if public.solve_mesa_store_v1('cache_clear',org,conn,v1,'1','2') <> 'true'::jsonb then raise exception 'Idempotência'; end if;
  if public.solve_mesa_store_v1('cache_read',org,conn,v1,'1','2') <> 'null'::jsonb then raise exception 'Cache revogado'; end if;
  perform public.solve_mesa_store_v1('cache_write',org,conn,v1,'1','2',p_payload=>payload);
  update solve_mesa_private.connections set cache_until=clock_timestamp()-interval '1 second'
    where org_id=org and connection_id=conn;
  if public.solve_mesa_store_v1('cache_read',org,conn,v1,'1','2') <> 'null'::jsonb then raise exception 'Expiração'; end if;
  v2 := (public.solve_mesa_store_v1('save',org,conn,p_token=>'ficticio-B',p_inbox=>'1',p_channel=>'2') #>> '{}')::uuid;
  if v2=v1 or exists(select 1 from vault.secrets where id=old_secret) then raise exception 'Rotação incompleta'; end if;
  if public.solve_mesa_store_v1('cache_write',org,conn,v1,'1','2',p_payload=>payload) <> 'false'::jsonb
    or public.solve_mesa_store_v1('cache_clear',org,conn,v1,'1','2') <> 'false'::jsonb
    or public.solve_mesa_store_v1('cache_read',org,conn,v2,'1','2') <> 'null'::jsonb then raise exception 'Cache antigo'; end if;
  perform public.solve_mesa_store_v1('remove',org,conn);
  perform public.solve_mesa_store_v1('remove',org,conn);
  if public.solve_mesa_store_v1('load',org,conn) <> 'null'::jsonb
    or (select count(*) from solve_mesa_private.changes where org_id=org and connection_id=conn) <> 3 then
    raise exception 'Exclusão ou histórico incompletos';
  end if;
end;
$test$;

set local role anon;
do $deny$
begin
  begin
    perform public.solve_mesa_store_v1('probe',current_setting('solve_test.org')::uuid,current_setting('solve_test.connection')::uuid);
    raise exception 'RPC acessível à role anon';
  exception when insufficient_privilege then null;
  end;
end;
$deny$;
reset role;

set local role authenticated;
do $deny$
begin
  begin
    perform 1 from solve_mesa_private.connections;
    raise exception 'Tabela acessível à role authenticated';
  exception when insufficient_privilege then null;
  end;
end;
$deny$;
reset role;

set local role service_role;
do $allow$
begin
  if public.solve_mesa_store_v1('probe',current_setting('solve_test.org')::uuid,current_setting('solve_test.connection')::uuid)
    <> '"solve-mesa/v1"'::jsonb then raise exception 'RPC indisponível à role service_role'; end if;
end;
$allow$;
reset role;
rollback;

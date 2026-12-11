begin;

create function pg_temp.assert_reference_denied(org uuid, conn uuid, payload jsonb, expected text default '42501')
returns void language plpgsql as $$
begin
  begin
    perform public.solve_mesa_context_reference_v1(org,conn,'reference',payload);
  exception when others then
    if sqlstate=expected then return; end if;
    raise;
  end;
  raise exception 'Referência indevidamente autorizada';
end $$;

do $test$
declare
  org uuid:=gen_random_uuid(); conn uuid:=gen_random_uuid(); ver uuid:=gen_random_uuid();
  other_org uuid:=gen_random_uuid(); other_conn uuid:=gen_random_uuid(); other_ver uuid:=gen_random_uuid();
  sibling_conn uuid:=gen_random_uuid(); sibling_ver uuid:=gen_random_uuid();
  scope_input jsonb:=jsonb_build_object('version',ver,'inboxId','11','channelAccountId','22');
  sample jsonb:='{"id":"123","inboxId":"11","originalChannelAccountId":"22","archived":false,"portalId":"33",
    "status":"OPEN","createdAt":"2026-01-20T08:00:00-03:00","latestMessageTimestamp":"2026-02-01T11:01:02.123Z",
    "assignedTo":"A-1","subject":"Assunto fictício","preview":"Texto fictício"}';
  payload jsonb:=scope_input||jsonb_build_object('thread',sample);
  changed jsonb; prior jsonb; run_payload jsonb;
  rpc regprocedure:='public.solve_mesa_context_reference_v1(uuid,uuid,text,jsonb)';
begin
  if has_function_privilege('anon',rpc,'execute') or has_function_privilege('authenticated',rpc,'execute')
    or not has_function_privilege('service_role',rpc,'execute') then raise exception 'ACL da referência'; end if;
  insert into solve_mesa_private.connections(org_id,connection_id,version,inbox_id,channel_id,secret_id)
    values(org,conn,ver,'11','22',gen_random_uuid()),(other_org,other_conn,other_ver,'11','22',gen_random_uuid());
  insert into solve_mesa_private.mirror_scopes(version,org_id,connection_id,inbox_id,channel_id,portal,app)
    values(ver,org,conn,'11','22','33','44'),(other_ver,other_org,other_conn,'11','22','33','44');
  perform pg_temp.assert_reference_denied(other_org,conn,payload);
  perform pg_temp.assert_reference_denied(org,other_conn,payload);
  perform pg_temp.assert_reference_denied(org,conn,payload||jsonb_build_object('version',other_ver));
  perform pg_temp.assert_reference_denied(org,conn,payload||'{"inboxId":"99"}');
  perform pg_temp.assert_reference_denied(org,conn,payload||'{"channelAccountId":"99"}');
  perform pg_temp.assert_reference_denied(org,conn,payload||'{"threadId":"999"}');
  foreach changed in array array['{"archived":true}'::jsonb,'{"archivedAt":"2026-01-21T01:00:00Z"}',
    '{"inboxId":"88"}','{"originalChannelAccountId":"77"}','{"portalId":"55"}'] loop
    perform pg_temp.assert_reference_denied(org,conn,scope_input||jsonb_build_object('thread',sample||changed));
  end loop;
  foreach changed in array array['{"id":"x"}'::jsonb,'{"status":"UNKNOWN"}','{"latestMessageTimestamp":"infinity"}',
    '{"latestMessageTimestamp":"2026-02-31T12:00:00Z"}','{"createdAt":"amanhã"}','{"createdAt":null,"latestMessageTimestamp":null}'] loop
    perform pg_temp.assert_reference_denied(org,conn,scope_input||jsonb_build_object('thread',sample||changed),'22023');
  end loop;
  begin
    perform public.solve_mesa_context_reference_v1(org,conn,'page',payload);
    raise exception 'Aceitou outra ação';
  exception when invalid_parameter_value then null; end;
  if exists(select 1 from solve_mesa_private.mirror_threads where version in(ver,other_ver)) then
    raise exception 'Acesso negado deixou referência'; end if;

  if public.solve_mesa_context_reference_v1(org,conn,'reference',payload) is distinct from true then
    raise exception 'Faltou referência'; end if;
  if not exists(select 1 from solve_mesa_private.mirror_threads t where t.version=ver and t.thread_id='123'
    and t.verified is null and t.pending_msg is null and t.pending_at is null and not t.hidden
    and t.activity='2026-02-01T11:01:02.123Z'::timestamptz and t.raw->>'assignedTo'='A-1'
    and not (t.raw ?| array['preview','subject']) and t.row_data=jsonb_build_object('id','123','status','OPEN',
      'latestMessageTimestamp',sample->>'latestMessageTimestamp')) then raise exception 'Referência não é mínima'; end if;
  if public.solve_mesa_mirror_v1(org,conn,'history',scope_input||'{"threadId":"123"}') is distinct from 'null'::jsonb then
    raise exception 'Referência passou como histórico'; end if;
  if exists(select 1 from solve_mesa_private.mirror_jobs where version=ver)
    or exists(select 1 from solve_mesa_private.copilot_jobs where version=ver)
    or exists(select 1 from solve_mesa_private.mirror_messages where version=ver)
    or exists(select 1 from solve_mesa_private.mirror_feed where version=ver) then
    raise exception 'Criou efeitos fora da referência'; end if;
  run_payload:=scope_input||jsonb_build_object('threadId','123','turn',repeat('a',64),'generation',repeat('b',64));
  if public.solve_mesa_run_v1(org,conn,'begin',run_payload)->>'id' is null then raise exception 'FK inacessível'; end if;
  update solve_mesa_private.mirror_threads set raw=raw||'{"sourceMarker":"original"}',
    row_data=row_data||'{"name":"Nome fictício"}',verified=now() where version=ver and thread_id='123';
  select to_jsonb(t) into strict prior from solve_mesa_private.mirror_threads t where t.version=ver and t.thread_id='123';
  if not public.solve_mesa_context_reference_v1(org,conn,'reference',scope_input||jsonb_build_object('thread',sample||'{"status":"CLOSED"}')) or
    prior is distinct from (select to_jsonb(t) from solve_mesa_private.mirror_threads t where t.version=ver and t.thread_id='123') then
    raise exception 'Requisição repetida alterou o espelho'; end if;

  update solve_mesa_private.mirror_threads set hidden=true where version=ver and thread_id='123';
  perform pg_temp.assert_reference_denied(org,conn,payload);
  update solve_mesa_private.mirror_threads set hidden=false,raw=raw||'{"archived":true}' where version=ver and thread_id='123';
  perform pg_temp.assert_reference_denied(org,conn,payload);
  delete from solve_mesa_private.mirror_threads where version=ver and thread_id='123';
  insert into solve_mesa_private.mirror_exclusions values(ver,'123');
  perform pg_temp.assert_reference_denied(org,conn,payload);
  delete from solve_mesa_private.mirror_exclusions where version=ver and thread_id='123';
  -- A privacy event can arrive on a different registered connection of the same
  -- portal. Its tombstone must also protect on-demand references on this one.
  insert into solve_mesa_private.connections(org_id,connection_id,version,inbox_id,channel_id,secret_id)
    values(org,sibling_conn,sibling_ver,'11','22',gen_random_uuid());
  insert into solve_mesa_private.mirror_scopes(version,org_id,connection_id,inbox_id,channel_id,portal,app)
    values(sibling_ver,org,sibling_conn,'11','22','33','44');
  perform public.solve_mesa_context_reference_v1(org,conn,'reference',payload);
  perform public.solve_mesa_mirror_write_v1(org,sibling_conn,'ingest',scope_input||jsonb_build_object(
    'version',sibling_ver,'portal','33','app','44','events',jsonb_build_array(jsonb_build_object(
    'key',repeat('e',64),'threadId','123','type','conversation.privacyDeletion'))));
  if exists(select 1 from solve_mesa_private.mirror_threads where version=ver and thread_id='123')
    then raise exception 'Exclusão não removeu a referência da outra conexão'; end if;
  perform pg_temp.assert_reference_denied(org,conn,payload);
  if not public.solve_mesa_context_reference_v1(other_org,other_conn,'reference',payload||jsonb_build_object('version',other_ver))
    then raise exception 'Exclusão atravessou organizações'; end if;
  delete from solve_mesa_private.mirror_erased where org_id=org and portal='33' and thread_id='123';
  update solve_mesa_private.mirror_scopes set denied=true where version=ver;
  perform pg_temp.assert_reference_denied(org,conn,payload);
  update solve_mesa_private.connections set version=gen_random_uuid() where org_id=org and connection_id=conn;
  perform pg_temp.assert_reference_denied(org,conn,payload);
  if exists(select 1 from solve_mesa_private.mirror_threads where version=ver) then raise exception 'Referência ressuscitada'; end if;
end $test$;

rollback;

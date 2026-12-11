begin;
do $fixture$
declare
  org uuid:=gen_random_uuid(); other_org uuid:=gen_random_uuid();
  t timestamptz:=now()-interval '5 minutes';
  ev jsonb; done jsonb; second_event jsonb; r jsonb; keyset jsonb;
  envs text[]:=array['hml']; payload jsonb:='{"bodyState":"available","body":{"count":3},"headers":{},"query":{},"bytes":11,"host":"local"}';
begin
  perform set_config('solve_governance_test.org',org::text,true);
  if has_function_privilege('authenticated','public.solve_governance_query_v1(text,uuid,text[],jsonb)','EXECUTE')
    or has_function_privilege('anon','public.solve_governance_write_v1(uuid,text,jsonb,integer,integer)','EXECUTE')
    or has_table_privilege('service_role','solve_mesa_private.api_request_payloads','SELECT')
    then raise exception 'Privilégios excessivos'; end if;
  ev:=jsonb_build_object('id','e1','traceId','t1','relatedTraceIds','[]'::jsonb,'parentId',null,'startedAt',t,'finishedAt',null,
    'durationMs',null,'method','POST','route','/test','provider','api','operation','config.test','direction','in','status',null,
    'attempt',1,'outcome','pending','environment','hml','origin','teste','revision',1,'request',payload,'response',null);
  done:=ev||jsonb_build_object('finishedAt',t+interval '10 ms','status',200,'durationMs',10,'revision',2,'outcome','success','response',payload);
  second_event:=done||jsonb_build_object('connectionId',org)||'{"id":"e2","traceId":"t2","relatedTraceIds":["t1"],"direction":"out","provider":"hubspot","status":429,"route":"/channels","operation":"channels.read","outcome":"error","durationMs":75}';
  perform public.solve_governance_write_v1(org,'hml',jsonb_build_array(ev,done,second_event,ev,done),30,7);
  perform public.solve_governance_write_v1(org,'hml',jsonb_build_array(done||jsonb_build_object('startedAt',t-interval '1 minute','status',500)),30,7);
  perform public.solve_governance_write_v1(other_org,'hml',jsonb_build_array(done||'{"id":"foreign-only"}'),30,7);
  perform public.solve_governance_write_v1(org,'local',jsonb_build_array(done||'{"id":"other-env","environment":"local"}'),30,7);
  r:=public.solve_governance_query_v1('summary',org,envs,'{}');
  if r->>'incoming'<>'1' or r->>'outgoing'<>'1' or r->>'failures'<>'1' or r->>'rateLimited'<>'1' or r->>'p95'<>'75'
    or jsonb_array_length(r->'byOperation')<>2 then raise exception 'Agregação incorreta: %',r; end if;
  r:=public.solve_governance_query_v1('summary',org,envs,jsonb_build_object('cutoff',t-interval '1 second'));
  if r->>'incoming'<>'0' or r->>'outgoing'<>'0' or r->>'p95' is not null then raise exception 'Corte incorreto'; end if;
  r:=public.solve_governance_query_v1('list',org,envs,'{"limit":1}');
  if r#>>'{events,0,id}'<>'e2' or r#>'{events,0,request}' is not null then raise exception 'Primeira página'; end if;
  keyset:=r->'nextKey';
  r:=public.solve_governance_query_v1('list',org,envs,jsonb_build_object('limit',1,'cursorTime',keyset->>0,'cursorId',keyset->>1));
  if r#>>'{events,0,id}'<>'e1' or r->>'nextKey' is not null then raise exception 'Segunda página'; end if;
  r:=public.solve_governance_query_v1('list',org,envs,'{"provider":"hubspot","direction":"out","result":"429","operation":"channels.read","route":"/channels"}');
  if jsonb_array_length(r->'events')<>1 then raise exception 'Filtros combinados'; end if;
  r:=public.solve_governance_query_v1('summary',org,envs,jsonb_build_object('connectionId',org::text));
  if r->>'incoming'<>'0' or r->>'outgoing'<>'1' then raise exception 'Filtro da conexão'; end if;
  r:=public.solve_governance_query_v1('summary',org,envs,'{"connectionId":"unconfigured"}');
  if r->>'incoming'<>'1' or r->>'outgoing'<>'0' or r->>'unknown'<>'0' then raise exception 'Conexão não salva'; end if;
  r:=public.solve_governance_query_v1('detail',org,envs,'{"id":"e1"}');
  if r#>>'{event,status}'<>'200' or r#>>'{event,revision}'<>'2' or r->'response' is distinct from payload then raise exception 'Revisão e payload'; end if;
  if public.solve_governance_query_v1('detail',org,envs,'{"id":"foreign-only"}') <> 'null'::jsonb
    or public.solve_governance_query_v1('detail',org,envs,'{"id":"other-env"}') <> 'null'::jsonb then raise exception 'Vazamento de detalhe'; end if;
  r:=public.solve_governance_query_v1('trace',org,envs,'{"id":"t1"}');
  if jsonb_array_length(r->'events')<>2 then raise exception 'Trace e vínculo compartilhado'; end if;
  perform public.solve_governance_write_v1(org,'hml',jsonb_build_array(done||jsonb_build_object('id','older','startedAt',t-interval '8 days','outcome','unknown')),30,7);
  r:=public.solve_governance_query_v1('summary',org,envs,'{}');
  if r->>'unknown'<>'1' then raise exception 'Contagem indeterminada'; end if;
  r:=public.solve_governance_query_v1('detail',org,envs,jsonb_build_object('id','older','from',t-interval '1 day'));
  if r#>>'{request,bodyState}'<>'expired' then raise exception 'Retenção de detalhe'; end if;
  perform public.solve_governance_write_v1(org,'hml','[]',1,0);
  if exists(select 1 from solve_mesa_private.api_request_events where org_id=org and id='older')
    or exists(select 1 from solve_mesa_private.api_request_payloads where org_id=org and environment='hml')
    or not exists(select 1 from solve_mesa_private.api_request_payloads where org_id=other_org) then raise exception 'Expurgo seletivo'; end if;
end;
$fixture$;
do $shared$
declare
  org uuid:=gen_random_uuid();
  common jsonb:=jsonb_build_object('startedAt',now(),'environment','hml','revision',2,'outcome','success',
    'operation','test','rootOperation','threads.list','provider','api','direction','in','relatedTraceIds','[]'::jsonb);
  rows jsonb; ids text[];
begin
  perform public.solve_governance_write_v1(org,'hml',jsonb_build_array(
    common||'{"id":"a","traceId":"A","sharedWorkIds":["group"]}',
    common||'{"id":"b","traceId":"B","sharedWorkIds":["group"]}',
    common||'{"id":"x","traceId":"A","parentId":"a","direction":"out","operation":"auth.user"}',
    common||'{"id":"y","traceId":"B","parentId":"b","direction":"out","operation":"storage.load"}',
    common||'{"id":"before","provider":"hubspot","traceId":"A","parentId":"a","direction":"out","sharedWorkId":"group"}',
    common||'{"id":"after","provider":"hubspot","traceId":"A","parentId":"a","direction":"out","sharedWorkId":"group","relatedTraceIds":["B"]}'
  ),30,7);
  perform public.solve_governance_write_v1(org,'other',jsonb_build_array(
    common||'{"id":"foreign-env","environment":"other","traceId":"Other","direction":"out","sharedWorkId":"group"}'
  ),30,7);
  rows:=public.solve_governance_query_v1('trace',org,array['hml','other'],'{"id":"B"}');
  select array_agg(e->>'id' order by e->>'id') into ids from jsonb_array_elements(rows->'events') as e;
  if ids is distinct from array['a','after','b','before','y'] then raise exception 'Trace da entrada concorrente: %',ids; end if;
  rows:=public.solve_governance_query_v1('trace',org,array['hml','other'],'{"id":"A"}');
  select array_agg(e->>'id' order by e->>'id') into ids from jsonb_array_elements(rows->'events') as e;
  if ids is distinct from array['a','after','before','x'] then raise exception 'Trace do iniciador: %',ids; end if;
  if exists (select 1 from jsonb_array_elements(rows->'events') as e where e->>'rootOperation' is distinct from 'threads.list')
    then raise exception 'Ação iniciadora ausente'; end if;
end;
$shared$;
set local role authenticated;
do $deny$ begin
  begin
    perform public.solve_governance_query_v1('summary',current_setting('solve_governance_test.org')::uuid,array['hml'],'{}');
    raise exception 'Usuário conseguiu consultar o histórico';
  exception when insufficient_privilege then null; end;
end; $deny$;
reset role;
set local role service_role;
do $allow$ begin
  if (public.solve_governance_query_v1('summary',current_setting('solve_governance_test.org')::uuid,array['hml'],'{}')->>'incoming')<>'1'
    then raise exception 'RPC de serviço indisponível'; end if;
end; $allow$;
reset role;
rollback;

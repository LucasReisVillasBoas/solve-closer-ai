begin;

create table solve_mesa_private.governance_scopes (
  org_id uuid not null, environment text not null,
  metadata_days integer not null check (metadata_days between 1 and 3650),
  payload_days integer not null check (payload_days between 0 and metadata_days),
  next_sweep timestamptz not null default now(),
  primary key (org_id, environment)
);
create table solve_mesa_private.api_request_events (
  org_id uuid not null, environment text not null,
  id text not null, trace_id text not null, started_at timestamptz not null,
  revision smallint not null check(revision in (1,2)),
  provider text not null, metadata jsonb not null,
  primary key (org_id, environment, id),
  foreign key (org_id, environment) references solve_mesa_private.governance_scopes
);
create index solve_event_time on solve_mesa_private.api_request_events(org_id,environment,started_at desc,id desc);
create index solve_event_provider_time on solve_mesa_private.api_request_events(org_id,environment,provider,started_at desc,id desc);
create index solve_event_trace on solve_mesa_private.api_request_events(org_id,environment,trace_id);
create index solve_related_traces on solve_mesa_private.api_request_events using gin ((metadata->'relatedTraceIds'));
create index solve_shared_work on solve_mesa_private.api_request_events (org_id,environment,(metadata->>'sharedWorkId'))
  where metadata->>'sharedWorkId' is not null;
create table solve_mesa_private.api_request_payloads (
  org_id uuid not null, environment text not null, id text not null, started_at timestamptz not null,
  request jsonb, response jsonb,
  primary key (org_id, environment, id),
  foreign key (org_id, environment, id) references solve_mesa_private.api_request_events on delete cascade
);
create index solve_payload_time on solve_mesa_private.api_request_payloads(org_id,environment,started_at);
alter table solve_mesa_private.governance_scopes enable row level security;
alter table solve_mesa_private.api_request_events enable row level security;
alter table solve_mesa_private.api_request_payloads enable row level security;
revoke all on solve_mesa_private.governance_scopes,solve_mesa_private.api_request_events,solve_mesa_private.api_request_payloads
  from public,anon,authenticated,service_role;

-- Used by cron even when no traffic reaches the application. Ingestion also sweeps a scope once an hour.
create function solve_mesa_private.governance_purge_v1() returns void
language plpgsql security definer set search_path='' as $$
declare s solve_mesa_private.governance_scopes%rowtype;
begin
  for s in select * from solve_mesa_private.governance_scopes where next_sweep <= now() for update skip locked loop
    delete from solve_mesa_private.api_request_events e where e.org_id=s.org_id and e.environment=s.environment
      and e.started_at < now()-make_interval(days=>s.metadata_days);
    delete from solve_mesa_private.api_request_payloads p where p.org_id=s.org_id and p.environment=s.environment
      and p.started_at < now()-make_interval(days=>s.payload_days);
    update solve_mesa_private.governance_scopes set next_sweep=now()+interval '1 hour'
      where org_id=s.org_id and environment=s.environment;
  end loop;
end; $$;
revoke all on function solve_mesa_private.governance_purge_v1() from public,anon,authenticated,service_role;

create function solve_mesa_private.governance_write_v1(
  p_org uuid,p_environment text,p_events jsonb,p_metadata_days integer,p_payload_days integer
) returns boolean language plpgsql security definer set search_path='' as $$
declare
  ev jsonb;
  meta jsonb;
  began timestamptz;
  event_id text;
  trace text;
  rev smallint;
  affected int;
begin
  if p_org is null or coalesce(p_environment,'') !~ '^[A-Za-z0-9_-]{1,48}$'
    or p_metadata_days is null or p_metadata_days not between 1 and 3650
    or p_payload_days is null or p_payload_days not between 0 and p_metadata_days then raise exception 'Invalid scope'; end if;
  if jsonb_typeof(p_events) is distinct from 'array' then raise exception 'Invalid events'; end if;
  if jsonb_array_length(p_events)>128 then raise exception 'Batch too large'; end if;
  insert into solve_mesa_private.governance_scopes as s(org_id,environment,metadata_days,payload_days)
    values(p_org,p_environment,p_metadata_days,p_payload_days) on conflict(org_id,environment) do update
    set metadata_days=excluded.metadata_days,payload_days=excluded.payload_days,next_sweep=now()
    where (s.metadata_days,s.payload_days) is distinct from (excluded.metadata_days,excluded.payload_days);
  if exists(select 1 from solve_mesa_private.governance_scopes where org_id=p_org and environment=p_environment and next_sweep<=now()) then
    perform solve_mesa_private.governance_purge_v1();
  end if;
  for ev in select value from jsonb_array_elements(p_events) loop
    event_id := ev->>'id'; trace := ev->>'traceId'; rev := (ev->>'revision')::smallint; began := (ev->>'startedAt')::timestamptz;
    if coalesce(length(event_id),0) not between 1 and 128 or coalesce(length(trace),0) not between 1 and 128
      or ev->>'environment' is distinct from p_environment or rev is null or rev not in (1,2) or began is null or not isfinite(began)
      or coalesce(ev->>'direction','') not in ('in','out') or coalesce(ev->>'outcome','') not in ('pending','unknown','success','error')
      then raise exception 'Invalid event'; end if;
    if began < now()-make_interval(days=>p_metadata_days) then continue; end if;
    select jsonb_object_agg(key,value) into meta from jsonb_each(ev)
      where key = any(array['id','traceId','parentId','relatedTraceIds','sharedWorkId','sharedWorkIds','rootOperation','startedAt','finishedAt','durationMs','method','route',
        'provider','operation','direction','status','attempt','outcome','environment','origin','revision','connectionId','transportError']);
    insert into solve_mesa_private.api_request_events as e(org_id,environment,id,trace_id,started_at,revision,provider,metadata)
      values(p_org,p_environment,event_id,trace,began,rev,ev->>'provider',meta)
      on conflict (org_id,environment,id) do update set revision=excluded.revision,metadata=excluded.metadata
      where e.revision<excluded.revision and e.started_at=excluded.started_at and e.trace_id=excluded.trace_id and e.provider=excluded.provider;
    get diagnostics affected = row_count;
    if affected=1 and p_payload_days>0 and began >= now()-make_interval(days=>p_payload_days) then
      if octet_length(coalesce((ev->'request')::text,''))>98304 or octet_length(coalesce((ev->'response')::text,''))>98304 then
        raise exception 'Payload too large'; end if;
      insert into solve_mesa_private.api_request_payloads(org_id,environment,id,started_at,request,response)
        values(p_org,p_environment,event_id,began,ev->'request',ev->'response')
        on conflict(org_id,environment,id) do update set request=excluded.request,response=excluded.response;
    end if;
  end loop;
  return true;
end; $$;

create function public.solve_governance_write_v1(
  p_org uuid,p_environment text,p_events jsonb,p_metadata_days integer,p_payload_days integer
) returns boolean language sql security invoker set search_path='' as $$
  select solve_mesa_private.governance_write_v1(p_org,p_environment,p_events,p_metadata_days,p_payload_days);
$$;
revoke all on function solve_mesa_private.governance_write_v1(uuid,text,jsonb,integer,integer) from public,anon,authenticated,service_role;
revoke all on function public.solve_governance_write_v1(uuid,text,jsonb,integer,integer) from public,anon,authenticated,service_role;
grant execute on function solve_mesa_private.governance_write_v1(uuid,text,jsonb,integer,integer) to service_role;
grant execute on function public.solve_governance_write_v1(uuid,text,jsonb,integer,integer) to service_role;

create function solve_mesa_private.governance_filter_v1(p_org uuid,p_environments text[],p_params jsonb)
returns setof solve_mesa_private.api_request_events language sql stable security invoker set search_path='' as $$
  select e.* from solve_mesa_private.api_request_events e
  join solve_mesa_private.governance_scopes s using(org_id,environment)
  where e.org_id=p_org and e.environment=any(p_environments)
    and e.started_at >= now()-make_interval(days=>s.metadata_days)
    and (p_params->>'environment' is null or e.environment=p_params->>'environment')
    and (p_params->>'from' is null or e.started_at >= (p_params->>'from')::timestamptz)
    and (p_params->>'to' is null or e.started_at <= (p_params->>'to')::timestamptz)
    and e.started_at <= coalesce((p_params->>'cutoff')::timestamptz,now())
    and (p_params->>'provider' is null or e.provider=p_params->>'provider')
    and (p_params->>'route' is null or e.metadata->>'route'=p_params->>'route')
    and (p_params->>'operation' is null or e.metadata->>'operation'=p_params->>'operation')
    and (p_params->>'direction' is null or e.metadata->>'direction'=p_params->>'direction')
    and (p_params->>'connectionId' is null or e.metadata->>'connectionId'=p_params->>'connectionId'
      or (p_params->>'connectionId'='unconfigured' and e.metadata->>'connectionId' is null))
    and (p_params->>'result' is null or e.metadata->>'outcome'=p_params->>'result'
      or (p_params->>'result' in ('429','rateLimited') and e.metadata->>'status'='429'));
$$;
revoke all on function solve_mesa_private.governance_filter_v1(uuid,text[],jsonb) from public,anon,authenticated,service_role;

create function solve_mesa_private.governance_query_v1(p_kind text,p_org uuid,p_environments text[],p_params jsonb)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  result jsonb;
  scope solve_mesa_private.api_request_events%rowtype;
  payload solve_mesa_private.api_request_payloads%rowtype;
  expired jsonb := '{"bodyState":"expired","body":null,"bytes":null,"headers":{},"query":{},"host":null}';
  page_size integer := greatest(1,least(coalesce((p_params->>'limit')::integer,50),100));
  cutoff_time timestamptz := coalesce((p_params->>'cutoff')::timestamptz,now());
  next_key jsonb;
begin
  if p_kind='summary' then
    with rows as materialized (select metadata m from solve_mesa_private.governance_filter_v1(p_org,p_environments,p_params)),
    totals as (select count(*) filter(where m->>'direction'='in') incoming,count(*) filter(where m->>'direction'='out') outgoing,
      count(*) filter(where m->>'outcome'='error') failures,count(*) filter(where m->>'status'='429') limited,
      count(*) filter(where m->>'outcome'='unknown') unknown_count,
      percentile_disc(0.95) within group(order by (m->>'durationMs')::numeric) filter(where m->>'durationMs' is not null) p95 from rows),
    endpoints as (select m->>'route' name,count(*) count from rows group by 1 order by count desc,name limit 20),
    operations as (select m->>'operation' name,count(*) count from rows group by 1 order by count desc,name limit 20)
    select jsonb_build_object('incoming',incoming,'outgoing',outgoing,'failures',failures,'rateLimited',limited,'unknown',unknown_count,'p95',p95,
      'byEndpoint',coalesce((select jsonb_agg(to_jsonb(endpoints) order by count desc,name) from endpoints),'[]'),
      'byOperation',coalesce((select jsonb_agg(to_jsonb(operations) order by count desc,name) from operations),'[]'))
      into result from totals;
  elsif p_kind='list' then
    with bounded as materialized (
      select * from solve_mesa_private.governance_filter_v1(p_org,p_environments,p_params) e
      where p_params->>'cursorTime' is null
        or (e.started_at,e.id,e.environment)<((p_params->>'cursorTime')::timestamptz,p_params->>'cursorId',coalesce(p_params->>'cursorEnvironment',''))
      order by started_at desc,id desc,environment desc limit page_size+1
    ), page as (select * from bounded order by started_at desc,id desc,environment desc limit page_size)
    select coalesce(jsonb_agg(metadata order by started_at desc,id desc,environment desc),'[]'),
      case when (select count(*) from bounded)>page_size then
        (select jsonb_build_array(metadata->>'startedAt',id,environment) from page order by started_at,id,environment limit 1) end
      into result,next_key from page;
    return jsonb_build_object('events',result,'nextKey',next_key,'cutoff',cutoff_time);
  elsif p_kind='detail' then
    select * into scope from solve_mesa_private.governance_filter_v1(p_org,p_environments,jsonb_build_object('environment',p_params->>'environment'))
      where id=p_params->>'id' order by started_at desc,environment limit 1;
    if not found then return 'null'::jsonb; end if;
    select p.* into payload from solve_mesa_private.api_request_payloads p
      join solve_mesa_private.governance_scopes s using(org_id,environment)
      where p.org_id=scope.org_id and p.environment=scope.environment and p.id=scope.id and s.payload_days>0
        and p.started_at >= now()-make_interval(days=>s.payload_days);
    if not found then return jsonb_build_object('event',scope.metadata,'request',expired,'response',expired); end if;
    result:=jsonb_build_object('event',scope.metadata,'request',payload.request,'response',payload.response);
  elsif p_kind='trace' then
    with visible as not materialized (
      select * from solve_mesa_private.governance_filter_v1(p_org,p_environments,jsonb_build_object('environment',p_params->>'environment'))
    ), direct as (
      select * from visible where trace_id=p_params->>'id' or (metadata->'relatedTraceIds') ? (p_params->>'id')
    ), memberships(environment,grp) as (
      select d.environment, g.value from direct d
        cross join lateral jsonb_array_elements_text(coalesce(d.metadata->'sharedWorkIds','[]'::jsonb)) as g(value)
        where d.trace_id=p_params->>'id' and d.metadata->>'direction'='in'
      union select d.environment,d.metadata->>'sharedWorkId' from direct d where d.metadata->>'sharedWorkId' is not null
    ), shared as (
      select e.* from visible e where e.metadata->>'direction'='out'
        and (e.environment,e.metadata->>'sharedWorkId') in (select m.environment,m.grp from memberships m)
    )
    select jsonb_build_object('events',coalesce(jsonb_agg(e.metadata order by e.started_at,e.id,e.environment),'[]')) into result
      from visible e where (e.environment,e.id) in (select environment,id from direct union select environment,id from shared)
        or (e.metadata->>'direction'='in' and (e.environment,e.id) in (select s.environment,s.metadata->>'parentId' from shared s));
  else raise exception 'Invalid query'; end if;
  return result;
end; $$;

create function public.solve_governance_query_v1(p_kind text,p_org uuid,p_environments text[],p_params jsonb)
returns jsonb language sql stable security invoker set search_path='' as $$
  select solve_mesa_private.governance_query_v1(p_kind,p_org,p_environments,p_params);
$$;
revoke all on function solve_mesa_private.governance_query_v1(text,uuid,text[],jsonb) from public,anon,authenticated,service_role;
revoke all on function public.solve_governance_query_v1(text,uuid,text[],jsonb) from public,anon,authenticated,service_role;
grant execute on function solve_mesa_private.governance_query_v1(text,uuid,text[],jsonb) to service_role;
grant execute on function public.solve_governance_query_v1(text,uuid,text[],jsonb) to service_role;

do $schedule$
begin
  if not exists(select 1 from pg_extension where extname='pg_cron')
    and exists(select 1 from pg_available_extensions where name='pg_cron')
    and coalesce(current_setting('shared_preload_libraries',true),'') like '%pg_cron%' then
    create extension if not exists pg_cron;
  end if;
  if exists(select 1 from pg_extension where extname='pg_cron') then
    perform cron.schedule('solve-governance-retention-v1','17 * * * *','select solve_mesa_private.governance_purge_v1()');
  end if;
end;
$schedule$;
notify pgrst,'reload schema';
commit;

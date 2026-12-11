begin;

create table solve_mesa_private.copilot_runs (
  version uuid not null,
  thread_id text not null,
  id uuid not null,
  turn_key text not null,
  generation text not null,
  started_at timestamptz not null default clock_timestamp(),
  state text not null check (state in ('pending','failed','complete')),
  recommendation jsonb,
  primary key (version,thread_id,id),
  foreign key (version,thread_id) references solve_mesa_private.mirror_threads(version,thread_id) on delete cascade
);
create unique index copilot_one_generation on solve_mesa_private.copilot_runs(version,thread_id,generation)
  where state in ('pending','complete');
create table solve_mesa_private.copilot_feedback (
  seq bigint generated always as identity primary key,
  version uuid not null,
  thread_id text not null,
  run_id uuid not null,
  actor text not null,
  target text not null,
  reaction text not null check (reaction in ('positive','neutral','negative')),
  comment text not null check (length(comment)<=2000 and (reaction='positive' or length(btrim(comment))>0)),
  operation_id text not null,
  updated_at timestamptz not null default clock_timestamp(),
  unique(version,thread_id,run_id,actor,operation_id),
  foreign key(version,thread_id,run_id) references solve_mesa_private.copilot_runs(version,thread_id,id) on delete cascade
);
alter table solve_mesa_private.copilot_runs enable row level security;
alter table solve_mesa_private.copilot_feedback enable row level security;
revoke all on solve_mesa_private.copilot_runs,solve_mesa_private.copilot_feedback from public,anon,authenticated,service_role;

create table solve_mesa_private.copilot_jobs (
  version uuid not null, thread_id text not null, message_id text not null,
  due timestamptz not null, lease uuid, lease_until timestamptz, attempts int not null default 0, error_code text,
  primary key(version,thread_id),
  foreign key(version,thread_id) references solve_mesa_private.mirror_threads(version,thread_id) on delete cascade
);
alter table solve_mesa_private.copilot_jobs enable row level security;
revoke all on solve_mesa_private.copilot_jobs from public,anon,authenticated,service_role;
create function solve_mesa_private.enqueue_copilot_turn() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.kind='incoming' and exists(select 1 from solve_mesa_private.mirror_threads where version=new.version
       and thread_id=new.thread_id and not hidden and row_data->>'status'='OPEN' and raw->>'assignedTo' ~ '^(A-)?[0-9]+$') then
    insert into solve_mesa_private.copilot_jobs(version,thread_id,message_id,due)
      values(new.version,new.thread_id,new.message_id,clock_timestamp()+interval '2 seconds')
      on conflict(version,thread_id) do update set message_id=excluded.message_id,due=excluded.due,
        lease=null,lease_until=null,attempts=0,error_code=null;
  elsif new.kind in ('outgoing','removed','privacy') then
    delete from solve_mesa_private.copilot_jobs where version=new.version and thread_id=new.thread_id;
  end if;
  return null;
end $$;
revoke all on function solve_mesa_private.enqueue_copilot_turn() from public,anon,authenticated,service_role;
create trigger enqueue_copilot_turn after insert on solve_mesa_private.mirror_feed for each row
  when(new.kind in ('incoming','outgoing','removed','privacy')) execute function solve_mesa_private.enqueue_copilot_turn();
insert into solve_mesa_private.copilot_jobs(version,thread_id,message_id,due)
  select version,thread_id,pending_msg,clock_timestamp()+interval '2 seconds' from solve_mesa_private.mirror_threads
  where pending_msg is not null and not hidden and row_data->>'status'='OPEN' and raw->>'assignedTo' ~ '^(A-)?[0-9]+$';

create function solve_mesa_private.cancel_ineligible_turn() returns trigger language plpgsql set search_path='' as $$
begin
  if new.hidden or new.row_data->>'status' is distinct from 'OPEN' or coalesce(new.raw->>'assignedTo','') !~ '^(A-)?[0-9]+$' then
    delete from solve_mesa_private.copilot_jobs where version=new.version and thread_id=new.thread_id;
    new.pending_msg:=null;
  end if;
  return new;
end $$;
create trigger cancel_ineligible_turn before update on solve_mesa_private.mirror_threads for each row execute function solve_mesa_private.cancel_ineligible_turn();
revoke all on function solve_mesa_private.cancel_ineligible_turn() from public,anon,authenticated,service_role;

create function solve_mesa_private.purge_thread_copilot() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.kind in ('privacy','removed') then
    delete from solve_mesa_private.copilot_runs r using solve_mesa_private.mirror_scopes s
    where r.version=s.version and r.thread_id=new.thread_id and s.org_id=new.org_id
      and s.connection_id=new.connection_id and (new.kind='privacy' or r.version=new.version);
  end if;
  return null;
end
$$;
revoke all on function solve_mesa_private.purge_thread_copilot() from public, anon, authenticated, service_role;
create trigger purge_thread_copilot after insert on solve_mesa_private.mirror_feed for each row
  when (new.kind in ('privacy','removed')) execute function solve_mesa_private.purge_thread_copilot();

create function public.solve_mesa_run_v1(p_org uuid,p_connection uuid,p_action text,p_input jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  v uuid := (p_input->>'version')::uuid;
  t text := p_input->>'threadId';
  g text := p_input->>'generation';
  k text := p_input->>'turn';
  rid uuid := (p_input->>'id')::uuid;
  who text := p_input->>'actor';
  r solve_mesa_private.copilot_runs%rowtype;
  verdict jsonb;
  f jsonb;
  old_feedback solve_mesa_private.copilot_feedback%rowtype;
  job solve_mesa_private.copilot_jobs%rowtype;
begin
  if p_action in ('claim','settle','lease') then
    perform 1 from solve_mesa_private.connections c join solve_mesa_private.mirror_scopes s on c.version=s.version
      where s.version=v and c.org_id=p_org and c.connection_id=p_connection and not s.denied
        and s.inbox_id=p_input->>'inboxId' and s.channel_id=p_input->>'channelAccountId' for share of c,s;
    if not found then raise exception 'Escopo indisponivel' using errcode='42501'; end if;
    if p_action='claim' then
      select j.* into job from solve_mesa_private.copilot_jobs j where j.version=v and
        j.due<=clock_timestamp() and (j.lease_until is null or j.lease_until<clock_timestamp())
        and j.attempts<12 order by j.due,j.thread_id for update skip locked limit 1;
      if not found then return null; end if;
      update solve_mesa_private.copilot_jobs set lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '3 minutes',
        attempts=attempts+1 where version=v and thread_id=job.thread_id returning * into job;
      return jsonb_build_object('threadId',job.thread_id,'messageId',job.message_id,'lease',job.lease);
    end if;
    select * into job from solve_mesa_private.copilot_jobs where version=v and thread_id=t and lease=(p_input->>'lease')::uuid for update;
    if not found then return 'false'; end if;
    if p_action='lease' then return to_jsonb(job.lease_until>clock_timestamp()); end if;
    if p_input->>'result' in ('complete','superseded') then
      delete from solve_mesa_private.copilot_jobs where version=v and thread_id=t;
    else
      update solve_mesa_private.copilot_jobs set lease=null,lease_until=null,
        error_code=left(p_input->>'result',50),attempts=case when p_input->>'result'='manual_review' then 12 else attempts end,
        due=clock_timestamp()+make_interval(secs=>least(300,2^least(job.attempts,8))::int)
        where version=v and thread_id=t;
    end if;
    return 'true';
  end if;
  -- O mesmo par autorizado que fornece o histórico também guarda a orientação.
  perform 1 from solve_mesa_private.connections c join solve_mesa_private.mirror_scopes s
    on s.org_id=c.org_id and s.connection_id=c.connection_id and s.version=c.version
    join solve_mesa_private.mirror_threads th on th.version=s.version and th.thread_id=t
    where s.org_id=p_org and s.connection_id=p_connection and s.version=v
    and not s.denied and not th.hidden and s.inbox_id=p_input->>'inboxId' and s.channel_id=p_input->>'channelAccountId' for share of c,s,th;
  if not found then raise exception 'Escopo indisponivel' using errcode='42501'; end if;
  if p_action in ('begin','complete','import','lookup') and coalesce(g,'') !~ '^[a-f0-9]{64}$' then raise exception 'Geracao invalida'; end if;
  if p_action in ('begin','complete','import','find') and coalesce(k,'') !~ '^[a-f0-9]{64}$' then raise exception 'Turno invalido'; end if;
  if p_action in ('begin','complete','import') then perform pg_advisory_xact_lock(hashtextextended(v::text||t||g,0)); end if;
  if p_action in ('begin','lookup') then
    select * into r from solve_mesa_private.copilot_runs where version=v and thread_id=t and generation=g and state in ('complete','pending');
    if p_action='lookup' then return case when r.state='complete' then r.recommendation end; end if;
    if r.state='complete' then return jsonb_build_object('run',r.recommendation); end if;
    if r.state='pending' and r.started_at>clock_timestamp()-interval '3 minutes' then return '{"busy":true}'; end if;
    update solve_mesa_private.copilot_runs set state='failed' where version=v and thread_id=t and id=r.id and state='pending';
    rid:=gen_random_uuid();
    insert into solve_mesa_private.copilot_runs(version,thread_id,id,turn_key,generation,state) values(v,t,rid,k,g,'pending');
    return jsonb_build_object('id',rid);
  elsif p_action in ('complete','import') then
    verdict:=p_input->'run';
    if jsonb_typeof(verdict->'plan') is distinct from 'array' or jsonb_typeof(verdict->'tools') is distinct from 'array'
       or not(verdict ? 'draft') or (verdict->>'id')::uuid is distinct from coalesce(rid,(verdict->>'id')::uuid) then raise exception 'Orientacao invalida'; end if;
    if p_action='complete' then
      if p_input ? 'lease' and not exists(select 1 from solve_mesa_private.copilot_jobs j where j.version=v and j.thread_id=t
           and j.message_id=verdict->'turnMessageIds'->>-1 and j.lease=(p_input->>'lease')::uuid and j.lease_until>clock_timestamp() for share)
      then raise exception 'Turno substituido' using errcode='23505'; end if;
      update solve_mesa_private.copilot_runs set state='complete',recommendation=verdict where
        version=v and thread_id=t and id=rid and generation=g and turn_key=k and state='pending';
      if not found then raise exception 'Reserva expirada'; end if;
      return verdict;
    end if;
    rid:=(verdict->>'id')::uuid;
    insert into solve_mesa_private.copilot_runs(version,thread_id,id,turn_key,generation,state,recommendation)
      values(v,t,rid,k,g,'complete',verdict) on conflict do nothing;
    perform 1 from solve_mesa_private.copilot_runs where version=v and thread_id=t and id=rid and turn_key=k and generation=g and recommendation=verdict;
    if not found then raise exception 'Conflito de importacao'; end if;
    for f in select value from jsonb_array_elements(p_input->'feedback') loop
      insert into solve_mesa_private.copilot_feedback(version,thread_id,run_id,actor,target,reaction,comment,operation_id,updated_at)
        values(v,t,rid,f->>'actor',f->>'target',f->>'reaction',f->>'comment',f->>'operationId',(f->>'updatedAt')::timestamptz)
        on conflict(version,thread_id,run_id,actor,operation_id) do nothing;
      perform 1 from solve_mesa_private.copilot_feedback where version=v and thread_id=t and run_id=rid and actor=f->>'actor'
        and operation_id=f->>'operationId' and reaction=f->>'reaction' and target=f->>'target' and comment=f->>'comment'
        and updated_at=(f->>'updatedAt')::timestamptz;
      if not found then raise exception 'Conflito de importacao de avaliacao'; end if;
    end loop;
    return jsonb_build_object('id',rid);
  elsif p_action='fail' then
    update solve_mesa_private.copilot_runs set state='failed' where version=v and thread_id=t and id=rid and state='pending';
    return 'true';
  elsif p_action in ('find','vote','review') then
    select * into r from solve_mesa_private.copilot_runs where version=v and thread_id=t and id=rid and state='complete';
    if not found then return null; end if;
    if p_action='find' then return case when r.turn_key=k then r.recommendation end; end if;
    if p_action='vote' then
      f:=p_input->'vote';
      if f->>'target' not in (rid::text,'model') and not exists
        (select 1 from jsonb_array_elements(r.recommendation->'tools') x where x->>'id'=f->>'target') then raise exception 'Alvo invalido'; end if;
      insert into solve_mesa_private.copilot_feedback(version,thread_id,run_id,actor,target,reaction,comment,operation_id)
        values(v,t,rid,who,f->>'target',f->>'reaction',btrim(f->>'comment'),f->>'operationId') on conflict do nothing;
      select * into strict old_feedback from solve_mesa_private.copilot_feedback where version=v and thread_id=t and run_id=rid and actor=who and operation_id=f->>'operationId';
      if row(old_feedback.target,old_feedback.comment,old_feedback.reaction) is distinct from row(f->>'target',btrim(f->>'comment'),f->>'reaction') then raise exception 'Conflito de avaliacao' using errcode='23505'; end if;
    end if;
    select jsonb_object_agg(x.target,jsonb_build_object('reaction',x.reaction,'comment',x.comment,'operationId',x.operation_id,'updatedAt',x.updated_at))
      into verdict from (select distinct on(target) * from solve_mesa_private.copilot_feedback
        where version=v and thread_id=t and run_id=rid and actor=who order by target,updated_at desc,seq desc) x;
    return r.recommendation||jsonb_build_object('feedback',coalesce(verdict,'{}'));
  end if;
  raise exception 'Acao desconhecida';
end
$$;
revoke all on function public.solve_mesa_run_v1(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.solve_mesa_run_v1(uuid,uuid,text,jsonb) to service_role;
commit;

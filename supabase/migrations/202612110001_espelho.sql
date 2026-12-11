begin;
create table solve_mesa_private.mirror_scopes (
 version uuid primary key, org_id uuid not null, connection_id uuid not null, inbox_id text not null, channel_id text not null,
 portal text not null, app text not null, scan_at timestamptz, denied boolean not null default false, cooldown_until timestamptz, feed_floor bigint not null default 0,
 unique(version,org_id,connection_id,inbox_id,channel_id),
 foreign key(org_id,connection_id) references solve_mesa_private.connections
);
create table solve_mesa_private.mirror_threads (
 version uuid references solve_mesa_private.mirror_scopes on delete cascade, thread_id text, raw jsonb not null,
 row_data jsonb not null, activity timestamptz not null, verified timestamptz, gaps integer not null default 0,
 pending_msg text, pending_at timestamptz, last_public_id text, hidden boolean not null default false, primary key(version,thread_id)
);
create index mirror_activity on solve_mesa_private.mirror_threads(version,activity desc,thread_id desc);
create table solve_mesa_private.mirror_announced(version uuid,thread_id text,message_id text,kind text,primary key(version,thread_id,message_id,kind),
 foreign key(version,thread_id) references solve_mesa_private.mirror_threads on delete cascade);
create table solve_mesa_private.mirror_messages (
 version uuid, thread_id text, message_id text, created timestamptz not null, modified timestamptz not null,
 raw jsonb not null, projection jsonb, media jsonb not null default '[]', gaps int not null, seen timestamptz not null,
 primary key(version,thread_id,message_id), foreign key(version,thread_id) references solve_mesa_private.mirror_threads on delete cascade
);
alter table solve_mesa_private.mirror_messages add column listed boolean not null default true;
create table solve_mesa_private.mirror_versions (
 version uuid not null,thread_id text not null,message_id text not null, recorded timestamptz not null default now(), value jsonb not null,
 foreign key(version,thread_id) references solve_mesa_private.mirror_threads on delete cascade
);
create function solve_mesa_private.mirror_revise() returns trigger language plpgsql set search_path='' as $$
begin
 if (old.raw,old.projection,old.media,old.listed) is distinct from (new.raw,new.projection,new.media,new.listed) then
  insert into solve_mesa_private.mirror_versions(version,thread_id,message_id,value) values(old.version,old.thread_id,old.message_id,to_jsonb(old));
 end if; return new;
end $$;
create trigger mirror_revision before update on solve_mesa_private.mirror_messages for each row execute function solve_mesa_private.mirror_revise();
create index mirror_message_time on solve_mesa_private.mirror_messages(version,thread_id,created desc,message_id desc);
create table solve_mesa_private.mirror_jobs (
 id bigint generated always as identity primary key, version uuid references solve_mesa_private.mirror_scopes on delete cascade,
 work_key text not null, kind text not null, thread_id text, event jsonb not null default '{}', checkpoint jsonb not null default '{}',
 attempt int not null default 0, started timestamptz, lease uuid, until_at timestamptz, due timestamptz not null default now(),
 state text not null default 'ready', error_code text, unique(version,work_key)
);
create index mirror_work on solve_mesa_private.mirror_jobs(version,state,due);
create table solve_mesa_private.mirror_receipts (
 version uuid references solve_mesa_private.mirror_scopes on delete cascade, key text, thread_id text not null,
 arrived timestamptz not null default now(), repeated integer not null default 0, envelope jsonb not null, primary key(version,key)
);
create table solve_mesa_private.mirror_erased (org_id uuid,portal text,thread_id text,primary key(org_id,portal,thread_id));
create table solve_mesa_private.mirror_exclusions(version uuid references solve_mesa_private.mirror_scopes on delete cascade,thread_id text,primary key(version,thread_id));
create table solve_mesa_private.mirror_feed (
 revision bigint generated always as identity primary key, org_id uuid not null,connection_id uuid not null,
 version uuid references solve_mesa_private.mirror_scopes on delete cascade, thread_id text not null, kind text not null,
 message_id text, at timestamptz not null default now()
);
create index mirror_changes on solve_mesa_private.mirror_feed(version,revision);
create table solve_mesa_private.mirror_transport (
 version uuid references solve_mesa_private.mirror_scopes on delete cascade, at timestamptz not null default now(),
 operation text not null, status int, duration_ms int not null, id uuid primary key
);
insert into storage.buckets(id,name,public) values('solve-mirror-private','solve-mirror-private',false) on conflict(id) do update set public=false;
create policy solve_mirror_server_only on storage.objects as restrictive for all to anon,authenticated
 using(bucket_id<>'solve-mirror-private') with check(bucket_id<>'solve-mirror-private');
create table solve_mesa_private.mirror_objects (
 version uuid references solve_mesa_private.mirror_scopes on delete cascade, thread_id text not null, message_id text not null, path text primary key,
 temporary boolean not null, created timestamptz not null default now(), logical_key text unique
);
create table solve_mesa_private.mirror_cleanup (path text primary key, due timestamptz not null);
create function solve_mesa_private.mirror_queue_delete() returns trigger language plpgsql set search_path='' as $$
begin insert into solve_mesa_private.mirror_cleanup values(old.path,clock_timestamp()+interval '3 minutes')
 on conflict(path) do update set due=excluded.due; return old; end $$;
create trigger mirror_queue_delete after delete on solve_mesa_private.mirror_objects for each row execute function solve_mesa_private.mirror_queue_delete();
create function solve_mesa_private.mirror_drop_media() returns trigger language plpgsql set search_path='' as $$
begin delete from solve_mesa_private.mirror_objects where version=old.version and thread_id=old.thread_id and message_id=old.message_id;
 return old; end $$;
create trigger mirror_drop_media after delete on solve_mesa_private.mirror_messages for each row execute function solve_mesa_private.mirror_drop_media();
create function public.solve_mesa_mirror_gc_v1(p_done text default null) returns jsonb language plpgsql security definer set search_path=pg_catalog,solve_mesa_private as $$
begin
 delete from mirror_objects where temporary and created<now()-interval '15 minutes';
 if p_done is not null then delete from mirror_cleanup where path=p_done and due<=now(); end if;
 return coalesce((select jsonb_agg(path) from (select path from mirror_cleanup where due<=now() order by due limit 25) g),'[]');
end $$;
create function solve_mesa_private.mirror_reset() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if old.version is distinct from new.version then
   update solve_mesa_private.mirror_scopes set denied=true where version=old.version;
   delete from solve_mesa_private.mirror_jobs where version=old.version;
 end if;
 return new;
end $$;
create trigger mirror_rotation after update of version on solve_mesa_private.connections for each row execute function solve_mesa_private.mirror_reset();
create function public.solve_mesa_mirror_write_v1(p_org uuid,p_connection uuid,p_action text,p_input jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,solve_mesa_private as $$
#variable_conflict use_column
declare
 v uuid; s mirror_scopes%rowtype; j mirror_jobs%rowtype; r record; x jsonb; m jsonb; t text; k text; n int;
 diff boolean:=false; kind text; clock timestamptz:=clock_timestamp(); scope mirror_scopes%rowtype;
 previous_verify timestamptz; last_public_at timestamptz; prior_id text; published text; active boolean; exposed boolean; audit jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_org::text||coalesce(p_input->>'portal',''),0));
 select version into v from connections where org_id=p_org and connection_id=p_connection and inbox_id=p_input->>'inboxId'
   and channel_id=p_input->>'channelAccountId' and version::text=p_input->>'version' for share;
 active:=found;
 if not active and p_action='ingest' then
   select version into v from mirror_scopes where org_id=p_org and connection_id=p_connection and version::text=p_input->>'version'
    and inbox_id=p_input->>'inboxId' and channel_id=p_input->>'channelAccountId';
 end if;
 if v is null then raise exception 'MIRROR_SCOPE'; end if;
 if p_action='init' then
   if coalesce(p_input->>'portal','') !~ '^\d+$' or coalesce(p_input->>'app','') !~ '^\d+$' then raise exception 'MIRROR_INSTALLATION'; end if;
   insert into mirror_scopes(version,org_id,connection_id,inbox_id,channel_id,portal,app) values(v,p_org,p_connection,
    p_input->>'inboxId',p_input->>'channelAccountId',p_input->>'portal',p_input->>'app') on conflict do nothing;
 end if;
 select * into strict s from mirror_scopes where version=v for update;
 if s.portal is distinct from p_input->>'portal' or s.app is distinct from p_input->>'app' then raise exception 'MIRROR_INSTALLATION'; end if;
 if p_action='init' then return 'true'; end if;
 if p_action='transport' then
   if p_input->>'operation' not in ('threads.list','threads.get','messages.list','messages.get','messages.original','files.sign','files.read','actors.get') then raise exception 'MIRROR_OPERATION'; end if;
   insert into mirror_transport values(v,clock,p_input->>'operation',(p_input->>'status')::int,(p_input->>'duration')::int,(p_input->>'id')::uuid)
     on conflict(id) do update set status=excluded.status,duration_ms=excluded.duration_ms where mirror_transport.version=v;
   select * into strict r from mirror_transport where version=v and id=(p_input->>'id')::uuid;
   perform solve_mesa_private.governance_write_v1(p_org,'mirror',jsonb_build_array(jsonb_build_object(
    'id',r.id,'traceId',(p_input->>'trace')::uuid,'rootOperation','mirror.synchronize','revision',case when p_input->>'done'='true' then 2 else 1 end,
    'startedAt',r.at,'finishedAt',case when p_input->>'done'='true' then clock end,'durationMs',r.duration_ms,'method','GET',
    'provider','hubspot','operation',r.operation,'route',r.operation,'direction','out','status',r.status,'attempt',coalesce((p_input->>'attempt')::int,1),
    'environment','mirror','origin','worker','connectionId',p_connection,'outcome',case when p_input->>'done' is null then 'pending'
      when r.status between 200 and 299 then 'success' when r.status is null then 'unknown' else 'error' end)),7,0);
   return 'true';
 end if;
 if p_action='ingest' then
   if p_input->>'auditId' is not null then
     audit:=jsonb_build_object('id',(p_input->>'auditId')::uuid,'traceId',(p_input->>'auditId')::uuid,'startedAt',(p_input->>'startedAt')::timestamptz,
      'direction','in','operation','mirror.webhook','rootOperation','mirror.webhook','route','/functions/v1/solve-hubspot-webhook',
      'method','POST','provider','hubspot','attempt',1,'environment','mirror','origin','webhook','connectionId',p_connection);
     perform solve_mesa_private.governance_write_v1(p_org,'mirror',jsonb_build_array(audit||jsonb_build_object('revision',1,'outcome','pending')),7,0);
   end if;
   if jsonb_typeof(p_input->'events') <> 'array' or jsonb_array_length(p_input->'events')>100 then raise exception 'MIRROR_BATCH'; end if;
   for x in select value from jsonb_array_elements(p_input->'events') loop
     t:=x->>'threadId'; k:=x->>'key';
     if coalesce(t,'') !~ '^\d{1,32}$' or coalesce(k,'') !~ '^[a-f0-9]{64}$' then raise exception 'MIRROR_EVENT'; end if;
     if x->>'type'='conversation.privacyDeletion' then
       insert into mirror_erased values(p_org,s.portal,t) on conflict do nothing;
       for scope in select * from mirror_scopes where org_id=p_org and portal=s.portal loop
         exposed:=exists(select 1 from mirror_threads where version=scope.version and thread_id=t);
         update connections set queue=null,cache_until=null where org_id=scope.org_id and connection_id=scope.connection_id and queue is not null;
         delete from mirror_threads where version=scope.version and thread_id=t;
         delete from mirror_objects where version=scope.version and thread_id=t;
         delete from mirror_jobs where version=scope.version and thread_id=t;
         delete from mirror_receipts where version=scope.version and thread_id=t;
         delete from mirror_feed where version=scope.version and thread_id=t and kind<>'privacy';
         if exposed and not exists(select 1 from mirror_feed where version=scope.version and thread_id=t and kind='privacy') then
           insert into mirror_feed(org_id,connection_id,version,thread_id,kind) values(scope.org_id,scope.connection_id,scope.version,t,'privacy');
         end if;
       end loop;
     elsif not exists(select 1 from mirror_erased where org_id=p_org and portal=s.portal and thread_id=t) then
       insert into mirror_receipts(version,key,thread_id,envelope) values(v,k,t,x) on conflict do nothing;
       if found then
         if active then insert into mirror_jobs(version,work_key,kind,thread_id,event) values(v,k,'live',t,x) on conflict do nothing; end if;
       else update mirror_receipts set repeated=repeated+1 where version=v and key=k; end if;
     end if;
   end loop;
   if audit is not null then
     perform solve_mesa_private.governance_write_v1(p_org,'mirror',jsonb_build_array(audit||jsonb_build_object('revision',2,'outcome','success',
       'finishedAt',clock_timestamp(),'durationMs',greatest(0,extract(epoch from clock_timestamp()-(p_input->>'startedAt')::timestamptz)*1000)::int,'status',204)),7,0);
   end if;
   return 'true';
 end if;
 if p_action='claim' then
   if s.cooldown_until>clock then return 'null'; end if;
   delete from mirror_transport where version=v and at<clock-interval '7 days';
   with removed as (delete from mirror_feed where version=v and at<clock-interval '7 days' returning revision)
     update mirror_scopes set feed_floor=greatest(feed_floor,coalesce((select max(revision) from removed),0)) where version=v;
   if s.scan_at is null or s.scan_at<clock-make_interval(secs=>greatest(60,least(86400,coalesce((p_input->>'intervalSec')::int,900)))) then
     insert into mirror_jobs(version,work_key,kind) values(v,'catalog','catalog') on conflict do nothing;
   end if;
   select * into j from mirror_jobs a where a.version=v and a.state='ready' and a.due<=clock and (a.until_at is null or a.until_at<=clock)
     and not exists(select 1 from mirror_jobs b where b.version=v and b.thread_id=a.thread_id and b.id<>a.id and b.until_at>clock)
     order by case a.kind when 'live' then 0 when 'catalog' then 1 else 2 end,a.due,a.id limit 1 for update skip locked;
   if not found then return 'null'; end if;
   update mirror_jobs set started=coalesce(started,clock),lease=gen_random_uuid(),until_at=clock+interval '120 seconds', attempt=attempt+1
     where id=j.id returning * into j;
   return jsonb_build_object('id',j.id::text,'lease',j.lease,'kind',j.kind,'threadId',j.thread_id,'event',j.event,'checkpoint',j.checkpoint,'attempt',j.attempt);
 end if;
 if p_action='replay' then
   update mirror_scopes set denied=false where version=v;
   update mirror_jobs set state='ready',attempt=0,due=clock,error_code=null where version=v and state='failed';
   return 'true';
 end if;
 select * into j from mirror_jobs where version=v and id=(p_input->>'jobId')::bigint and lease=(p_input->>'lease')::uuid and until_at>clock for update;
 if not found then raise exception 'MIRROR_LEASE'; end if;
 if p_action='renew' then
   if s.cooldown_until>clock then return 'false'; end if;
   update mirror_jobs set until_at=clock+interval '120 seconds' where id=j.id;return 'true';
 end if;
 t:=j.thread_id;
 if p_action='fail' then
   k:=p_input->>'code'; if k not in ('access','rate','network','unavailable','not_visible','schema','cycle','oversize') then k:='unavailable'; end if;
   if k='access' then update mirror_scopes set denied=true where version=v; end if;
   if k='rate' then update mirror_scopes set cooldown_until=greatest(cooldown_until,clock+make_interval(secs=>least(86400,greatest(1,(p_input->>'wait')::int))))
     where org_id=p_org and portal=s.portal and app=s.app; end if;
   update mirror_jobs set lease=null,until_at=null,error_code=k,state=case when attempt>=8 then 'failed' else 'ready' end,
    due=clock+make_interval(secs=>least(86400,greatest(1,(p_input->>'wait')::int))) where id=j.id;
   return 'true';
 end if;
 if p_action='catalog' and j.kind='catalog' then
   if p_input->'next' is not null and p_input->'next'<>'null' then
     update mirror_jobs set checkpoint=p_input->'next',lease=null,until_at=null,attempt=0 where id=j.id;
   else
     for t in select value from jsonb_array_elements_text(p_input->'threads') union select thread_id from mirror_threads where version=v loop
       if not exists(select 1 from mirror_erased where org_id=p_org and portal=s.portal and thread_id=t) then
         insert into mirror_jobs(version,work_key,kind,thread_id) values(v,'refresh:'||t,'refresh',t) on conflict do nothing;
       end if;
     end loop;
     update mirror_scopes set scan_at=clock where version=v;
     delete from mirror_jobs where id=j.id;
   end if; return 'true';
 end if;
 if t is null then raise exception 'MIRROR_THREAD'; end if;
 if p_action='reserve_media' then
   if coalesce(p_input->>'path','') !~ '^[a-f0-9-]{36}/[a-f0-9]{64}$' or split_part(p_input->>'path','/',1)<>v::text
     or exists(select 1 from mirror_erased where org_id=p_org and portal=s.portal and thread_id=t) then raise exception 'MIRROR_MEDIA'; end if;
   select path into k from mirror_objects where logical_key=p_input->>'path' and version=v and thread_id=t and message_id=p_input->>'messageId';
   if k is null then
     k:=case when coalesce((p_input->>'temporary')::boolean,false) then p_input->>'path' else v::text||'/'||replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','') end;
     insert into mirror_objects(version,thread_id,message_id,path,temporary,logical_key) values(v,t,p_input->>'messageId',k,coalesce((p_input->>'temporary')::boolean,false),p_input->>'path');
   end if;
   return to_jsonb(k);
 end if;
 if p_action='retire_temp' then delete from mirror_objects where version=v and thread_id=t and temporary and path=p_input->>'path';return 'true';end if;
 if p_action='remove' then
   if p_input->>'reason'='outside' then
     insert into mirror_exclusions values(v,t) on conflict do nothing;
     delete from mirror_threads where version=v and thread_id=t;
   else update mirror_threads set hidden=true,pending_msg=null where version=v and thread_id=t and not hidden; end if;
   if found then insert into mirror_feed(org_id,connection_id,version,thread_id,kind) values(p_org,p_connection,v,t,'removed'); end if;
   if p_input->>'reason'='outside' then delete from mirror_objects where version=v and thread_id=t; end if;
   delete from mirror_jobs where id=j.id; return 'true';
 end if;
 if p_action<>'page' then raise exception 'MIRROR_ACTION'; end if;
 x:=p_input->'thread';
 if x->>'id' is distinct from t or x->>'inboxId' is distinct from s.inbox_id or x->>'originalChannelAccountId' is distinct from s.channel_id then raise exception 'MIRROR_SCOPE'; end if;
 if exists(select 1 from mirror_erased where org_id=p_org and portal=s.portal and thread_id=t) then raise exception 'MIRROR_ERASED'; end if;
 delete from mirror_exclusions where version=v and thread_id=t;
 insert into mirror_threads(version,thread_id,raw,row_data,activity) values(v,t,x,p_input->'row',(p_input->'row'->>'latestMessageTimestamp')::timestamptz)
 on conflict(version,thread_id) do update set raw=excluded.raw,activity=excluded.activity,hidden=false,
 row_data=excluded.row_data || case when excluded.row_data->>'name' is null then jsonb_build_object('name',mirror_threads.row_data->'name') else '{}' end
 where mirror_threads.hidden or mirror_threads.raw is distinct from excluded.raw or excluded.row_data->>'name' is not null and mirror_threads.row_data->>'name' is distinct from excluded.row_data->>'name';
 diff:=found;
 for m in select value from jsonb_array_elements(p_input->'messages') loop
   if m->'raw'->>'channelAccountId' is not null and m->'raw'->>'channelAccountId' <> s.channel_id then raise exception 'MIRROR_CHANNEL'; end if;
   select raw,projection,media,gaps,modified,listed into r from mirror_messages where version=v and thread_id=t and message_id=m->'raw'->>'id';
   if not found or not r.listed or ((m->>'modified')::timestamptz>=r.modified and
     (r.raw,r.projection,r.media,r.gaps) is distinct from (m->'raw',nullif(m->'projection','null'),m->'media',(m->>'gaps')::int)) then
     insert into mirror_messages values(v,t,m->'raw'->>'id',(m->'raw'->>'createdAt')::timestamptz,(m->>'modified')::timestamptz,
       m->'raw',nullif(m->'projection','null'),m->'media',(m->>'gaps')::int,clock)
     on conflict(version,thread_id,message_id) do update set raw=excluded.raw,projection=excluded.projection,media=excluded.media,
       modified=excluded.modified,gaps=excluded.gaps,seen=clock,listed=true;
     diff:=true;
   else update mirror_messages set seen=clock where version=v and thread_id=t and message_id=m->'raw'->>'id'; end if;
 end loop;
 if j.kind='refresh' and p_input->'next' is not null and p_input->'next'<>'null' then
    update mirror_jobs set checkpoint=p_input->'next',lease=null,until_at=null,attempt=0 where id=j.id;
 else
    if j.kind='refresh' then
      select verified into previous_verify from mirror_threads where version=v and thread_id=t;
      update mirror_messages set listed=false where version=v and thread_id=t and seen<j.started and listed;
      diff:=diff or found or previous_verify is null;
      update mirror_threads set verified=clock,gaps=(select coalesce(sum(gaps),0) from mirror_messages where version=v and thread_id=t and listed) where version=v and thread_id=t;
    elsif not exists(select 1 from mirror_threads where version=v and thread_id=t and verified is not null) then
      insert into mirror_jobs(version,work_key,kind,thread_id) values(v,'refresh:'||t,'refresh',t) on conflict do nothing;
    end if;
    delete from mirror_jobs where id=j.id;
 end if;
 kind:='history';
 if j.kind='refresh' and coalesce(p_input->'next','null')='null' then
   select projection into m from mirror_messages where version=v and thread_id=t and listed and
     (projection->>'kind'='in' or (projection->>'kind'='out' and not coalesce((projection->>'automated')::boolean,false)))
     order by created desc,message_id desc limit 1;
   if m is not null then
     select pending_at,last_public_id into last_public_at,prior_id from mirror_threads where version=v and thread_id=t;
     if previous_verify is not null and (last_public_at is null or (last_public_at,coalesce(prior_id,''))<((m->>'createdAt')::timestamptz,m->>'id')) then
       if m->>'kind'='in' and coalesce(x->>'assignedTo','') ~ '^(A-)?[0-9]+$' then kind:='incoming'; published:=m->>'id';
       elsif m->>'kind'='out' then kind:='outgoing';published:=m->>'id';end if;
       update mirror_threads set pending_msg=case when kind='incoming' then published end,pending_at=(m->>'createdAt')::timestamptz,last_public_id=m->>'id' where version=v and thread_id=t;
     elsif previous_verify is null then
       update mirror_threads set pending_at=(m->>'createdAt')::timestamptz,last_public_id=m->>'id',
        pending_msg=case when pending_msg=m->>'id' then pending_msg end where version=v and thread_id=t and (pending_at is null or pending_at<=(m->>'createdAt')::timestamptz);
     end if;
   end if;
 end if;
 if j.event->>'type'='conversation.newMessage' then
   select projection into m from mirror_messages where version=v and thread_id=t and message_id=j.event->>'messageId';
   if m->>'kind'='in' and coalesce(x->>'assignedTo','') ~ '^(A-)?[0-9]+$' then kind:='incoming';
   elsif m->>'kind'='out' and coalesce((m->>'automated')::boolean,false)=false then kind:='outgoing'; end if;
   if kind in ('incoming','outgoing') then
     update mirror_threads set pending_msg=case when kind='incoming' then m->>'id' end,pending_at=(m->>'createdAt')::timestamptz,last_public_id=m->>'id'
       where version=v and thread_id=t and (pending_at is null or (pending_at,coalesce(last_public_id,''))<=((m->>'createdAt')::timestamptz,m->>'id'));
     if not found then kind:='history'; end if;
   end if;
 end if;
 if kind in ('incoming','outgoing') then
   insert into mirror_announced values(v,t,coalesce(published,j.event->>'messageId'),kind) on conflict do nothing;
   if not found then kind:='history'; end if;
 end if;
 if diff or kind<>'history' then
   insert into mirror_feed(org_id,connection_id,version,thread_id,kind,message_id) values(p_org,p_connection,v,t,kind,coalesce(published,j.event->>'messageId'));
 end if;
 return 'true';
end $$;

create function public.solve_mesa_mirror_v1(p_org uuid,p_connection uuid,p_action text,p_input jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,solve_mesa_private as $$
#variable_conflict use_column
declare s mirror_scopes%rowtype; t mirror_threads%rowtype; a mirror_messages%rowtype; v uuid; n int;
 x jsonb; latest bigint; oldest bigint; since_rev bigint; ver text; tid text; more boolean; anchor text; stale interval;
begin
 select sc.* into s from mirror_scopes sc join connections c using(org_id,connection_id,version,inbox_id,channel_id)
 where sc.org_id=p_org and sc.connection_id=p_connection and sc.inbox_id=p_input->>'inboxId'
 and sc.channel_id=p_input->>'channelAccountId' and sc.version::text=p_input->>'version' for share of c;
 if not found then
   if exists(select 1 from connections c where c.org_id=p_org and c.connection_id=p_connection and c.inbox_id=p_input->>'inboxId'
      and c.channel_id=p_input->>'channelAccountId' and c.version::text=p_input->>'version') then
        if p_action='visible_candidates' then return '[]';end if;
        if p_action in ('history','attachment') then raise insufficient_privilege using message='MIRROR_INSTALLATION';end if;
        return 'null';
   end if;
   raise insufficient_privilege using message='MIRROR_SCOPE';
 end if;
 v:=s.version; ver:=v::text; tid:=p_input->>'threadId';
 select max(revision),min(revision) into latest,oldest from mirror_feed where version=v;
 latest:=greatest(coalesce(latest,0),s.feed_floor);
 stale:=interval '1 hour';
 if p_action='health' then
   return jsonb_build_object('scannedAt',s.scan_at,'denied',s.denied,'cooldownUntil',s.cooldown_until,'verifiedThreads',(select count(*) from mirror_threads where version=v and verified>now()-stale),
    'gaps',(select coalesce(sum(gaps),0) from mirror_threads where version=v),'pending',(select count(*) from mirror_jobs where version=v and state='ready'),
    'failed',(select count(*) from mirror_jobs where version=v and state='failed'),'oldestPending',(select min(due) from mirror_jobs where version=v and state='ready'),
    'duplicates',(select coalesce(sum(repeated),0) from mirror_receipts where version=v),
    'rateLimited7d',(select count(*) from mirror_transport where version=v and status=429));
 end if;
 if s.denied then raise insufficient_privilege using message='MIRROR_DENIED'; end if;
 if p_action='visible_candidates' then
   if jsonb_typeof(p_input->'ids') is distinct from 'array' or jsonb_array_length(p_input->'ids')>100 then raise exception 'MIRROR_CANDIDATES';end if;
   select coalesce(jsonb_agg(c.id order by c.ord),'[]') into x from jsonb_array_elements_text(p_input->'ids') with ordinality c(id,ord)
    where c.id ~ '^[0-9]{1,32}$' and not exists(select 1 from mirror_erased e where e.org_id=p_org and e.portal=s.portal and e.thread_id=c.id)
     and not exists(select 1 from mirror_exclusions e where e.version=v and e.thread_id=c.id)
     and not exists(select 1 from mirror_threads a where a.version=v and a.thread_id=c.id and a.hidden);
   return x;
 end if;
 if p_action='changes' then
   anchor:=p_input->>'cursor';
   if split_part(anchor,':',1)=ver and split_part(anchor,':',2) ~ '^[0-9]{1,18}$' then since_rev:=split_part(anchor,':',2)::bigint; end if;
   if since_rev is null or since_rev>latest or since_rev<s.feed_floor then
     return jsonb_build_object('cursor',ver||':'||latest,'reset',true,'changes','[]'::jsonb); end if;
   select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('threadId',thread_id,'kind',kind,'revision',revision::text,'messageId',message_id)) order by revision),'[]'),
     coalesce(max(revision),since_rev) into x,since_rev from (select * from mirror_feed where version=v and revision>since_rev order by revision limit 200) f;
   return jsonb_build_object('cursor',ver||':'||since_rev,'reset',false,'changes',x);
 end if;
 if p_action='pending_turns' then
   n:=greatest(1,least(coalesce((p_input->>'limit')::int,100),100)); anchor:=coalesce(p_input->>'cursor','');
   if anchor<>'' and split_part(anchor,':',1)<>ver then return 'null'; end if;
   select coalesce(jsonb_agg(jsonb_build_object('threadId',r.thread_id,'messageId',r.pending_msg,'revision',coalesce(r.rev,0)::text) order by r.thread_id),'[]')
     into x from (select t0.thread_id,t0.pending_msg,(select max(revision) from mirror_feed f where f.version=v and f.thread_id=t0.thread_id) rev
       from mirror_threads t0 where version=v and not hidden and pending_msg is not null and thread_id>split_part(anchor,':',2) order by thread_id limit n) r;
   return jsonb_build_object('items',x,'nextCursor',case when jsonb_array_length(x)=n then ver||':'||(x->-1->>'threadId') end);
 end if;
 if p_action='queue' then
   if s.scan_at is null or s.scan_at<now()-stale or exists(select 1 from mirror_jobs j where j.version=v and j.kind='refresh'
    and not exists(select 1 from mirror_threads a where a.version=v and a.thread_id=j.thread_id)) then return 'null'; end if;
   select coalesce(jsonb_agg(r.row_data || jsonb_build_object('name',coalesce(r.row_data->>'name','Conversa '||r.thread_id),
    'preview',coalesce(r.preview,''),'previewUnavailable',r.preview is null) order by r.activity desc,r.thread_id::numeric desc),'[]'),
    count(*) filter(where r.preview is null) into x,n from
    (select a.*, (select case when m.projection->>'kind'='note' then 'Nota interna · ' else '' end||left(m.projection->>'text',180)
      from mirror_messages m where m.version=v and m.thread_id=a.thread_id and m.listed and m.projection is not null order by m.created desc,m.message_id desc limit 1) preview
     from mirror_threads a where a.version=v and not a.hidden order by a.activity desc,a.thread_id::numeric desc limit 100) r;
   return jsonb_build_object('threads',x,'updatedAt',greatest(s.scan_at,(select max(at) from mirror_feed where version=v)),
    'unavailablePreviews',n,'source','mirror','coverage',jsonb_build_object('scannedAt',s.scan_at));
 end if;
 if p_action not in ('history','attachment') then raise exception 'MIRROR_ACTION'; end if;
 if exists(select 1 from mirror_erased where org_id=p_org and portal=s.portal and thread_id=tid)
    or exists(select 1 from mirror_exclusions where version=v and thread_id=tid) then raise insufficient_privilege using message='MIRROR_DENIED'; end if;
 select * into t from mirror_threads z where z.version=v and z.thread_id=tid;
 if t.hidden then raise insufficient_privilege using message='MIRROR_DENIED'; end if;
 if not found or t.verified is null or t.verified<now()-stale then return 'null'; end if;
 if p_action='attachment' then
   select media_item into x from mirror_messages m cross join lateral jsonb_array_elements(m.media) media_item
    where m.version=v and m.thread_id=tid and m.listed and m.message_id=p_input->>'messageId' and media_item->>'fileId'=p_input->>'fileId' limit 1;
   return coalesce(x,'null');
 end if;
 n:=greatest(1,least(coalesce((p_input->>'limit')::int,20),100)); anchor:=p_input->>'after';
 if coalesce(anchor,'')<>'' then
   if left(anchor,length('mirror:'||ver||':'||tid||':'))<>'mirror:'||ver||':'||tid||':' then return 'null'; end if;
   select * into a from mirror_messages m where m.version=v and m.thread_id=tid and m.message_id=substr(anchor,length('mirror:'||ver||':'||tid||':')+1);
   if not found then return 'null'; end if;
 end if;
 select coalesce(jsonb_agg(r.projection order by r.created,r.message_id),'[]') into x from (select m.projection,m.created,m.message_id
 from mirror_messages m where m.version=v and m.thread_id=tid and m.listed and m.projection is not null and
 (a.message_id is null or (m.created,m.message_id)<(a.created,a.message_id)) order by m.created desc,m.message_id desc limit n+1) r;
 more:=jsonb_array_length(x)>n; if more then x:=x-0; end if;
 return jsonb_build_object('messages',x,'nextAfter',case when more then 'mirror:'||ver||':'||tid||':'||(x->0->>'id') end,'source','mirror',
 'revision',coalesce((select max(revision) from mirror_feed where version=v and thread_id=tid),0)::text,
 'coverage',jsonb_build_object('complete',t.gaps=0,'gaps',t.gaps,'verifiedAt',t.verified));
end $$;
do $$ declare tab text; begin
 foreach tab in array array['mirror_scopes','mirror_threads','mirror_messages','mirror_versions','mirror_announced','mirror_jobs','mirror_receipts','mirror_erased','mirror_exclusions','mirror_feed','mirror_transport','mirror_objects','mirror_cleanup'] loop
   execute format('alter table solve_mesa_private.%I enable row level security',tab);
   execute format('revoke all on table solve_mesa_private.%I from public,anon,authenticated,service_role',tab);
 end loop;
end $$;
revoke all on function public.solve_mesa_mirror_v1(uuid,uuid,text,jsonb),public.solve_mesa_mirror_write_v1(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.solve_mesa_mirror_v1(uuid,uuid,text,jsonb),public.solve_mesa_mirror_write_v1(uuid,uuid,text,jsonb) to service_role;
revoke all on function solve_mesa_private.mirror_reset() from public,anon,authenticated,service_role;
revoke all on function public.solve_mesa_mirror_gc_v1(text) from public,anon,authenticated;
grant execute on function public.solve_mesa_mirror_gc_v1(text) to service_role;
notify pgrst,'reload schema';
commit;

begin;

create extension if not exists supabase_vault with schema vault;
create schema solve_mesa_private;
revoke all on schema solve_mesa_private from public, anon, authenticated, service_role;

-- An operator enrolls an authorized pair in the dedicated project before the server can write.
create table solve_mesa_private.connections (
  org_id uuid not null,
  connection_id uuid not null,
  version uuid,
  secret_id uuid unique,
  inbox_id text,
  channel_id text,
  queue jsonb,
  cache_until timestamptz,
  primary key (org_id, connection_id),
  check (num_nonnulls(version, secret_id, inbox_id, channel_id) in (0, 4)),
  check ((queue is null) = (cache_until is null)),
  check (queue is null or version is not null)
);

create table solve_mesa_private.changes (
  org_id uuid not null,
  connection_id uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  operation text not null check (operation in ('save','remove')),
  old_version uuid,
  new_version uuid,
  foreign key (org_id, connection_id) references solve_mesa_private.connections
);
alter table solve_mesa_private.connections enable row level security;
alter table solve_mesa_private.changes enable row level security;
revoke all on all tables in schema solve_mesa_private from public, anon, authenticated, service_role;

create function solve_mesa_private.store(
  p_op text, p_org uuid, p_connection uuid, p_version uuid, p_inbox text, p_channel text, p_token text, p_payload jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  current_row solve_mesa_private.connections%rowtype;
  next_version uuid;
  next_secret uuid;
  plain_token text;
  snapshot_time timestamptz;
begin
  -- Same lock for replacement, deletion, and cache writes. An in-flight old read never recreates an old cache.
  select * into current_row from solve_mesa_private.connections
    where org_id = p_org and connection_id = p_connection for update;
  if not found then raise exception 'Unregistered Solve connection'; end if;

  case p_op
  when 'probe' then return to_jsonb('solve-mesa/v1'::text);
  when 'load' then
    if current_row.version is null then return 'null'::jsonb; end if;
    select decrypted_secret into strict plain_token from vault.decrypted_secrets where id = current_row.secret_id;
    return jsonb_build_object('token',plain_token,'inboxId',current_row.inbox_id,
      'channelAccountId',current_row.channel_id,'version',current_row.version);
  when 'save' then
    if p_token is null or length(trim(p_token)) not between 1 and 8192
      or coalesce(p_inbox,'') !~ '^[0-9]{1,32}$' or coalesce(p_channel,'') !~ '^[0-9]{1,32}$' then
      raise exception 'Invalid Solve configuration';
    end if;
    next_version := gen_random_uuid();
    next_secret := vault.create_secret(p_token);
    update solve_mesa_private.connections set version = next_version, secret_id = next_secret,
      inbox_id = p_inbox, channel_id = p_channel, queue = null, cache_until = null
      where org_id = p_org and connection_id = p_connection;
    if current_row.secret_id is not null then delete from vault.secrets where id = current_row.secret_id; end if;
    insert into solve_mesa_private.changes (org_id,connection_id,operation,old_version,new_version)
      values (p_org,p_connection,'save',current_row.version,next_version);
    return to_jsonb(next_version);
  when 'remove' then
    if current_row.version is not null then
      update solve_mesa_private.connections set version = null, secret_id = null, inbox_id = null,
        channel_id = null, queue = null, cache_until = null where org_id = p_org and connection_id = p_connection;
      delete from vault.secrets where id = current_row.secret_id;
      insert into solve_mesa_private.changes (org_id,connection_id,operation,old_version)
        values (p_org,p_connection,'remove',current_row.version);
    end if;
    return 'true'::jsonb;
  when 'cache_read', 'cache_write', 'cache_clear' then
    if current_row.version is null or current_row.version is distinct from p_version
      or current_row.inbox_id is distinct from p_inbox or current_row.channel_id is distinct from p_channel then
      return case when p_op = 'cache_read' then 'null'::jsonb else 'false'::jsonb end;
    end if;
    if p_op = 'cache_clear' then
      update solve_mesa_private.connections set queue = null, cache_until = null
        where org_id = p_org and connection_id = p_connection;
      return 'true'::jsonb;
    end if;
    if p_op = 'cache_read' then
      if current_row.cache_until > clock_timestamp() then return current_row.queue; end if;
      return 'null'::jsonb;
    end if;
    if jsonb_typeof(p_payload->'threads') is distinct from 'array'
      or jsonb_typeof(p_payload->'updatedAt') is distinct from 'string' then raise exception 'Invalid queue'; end if;
    if jsonb_array_length(p_payload->'threads') > 100 or octet_length(p_payload::text) > 1048576 then raise exception 'Invalid queue'; end if;
    snapshot_time := (p_payload->>'updatedAt')::timestamptz;
    if not isfinite(snapshot_time) or snapshot_time > clock_timestamp() + interval '10 seconds'
      or snapshot_time + interval '60 seconds' <= clock_timestamp()
      or snapshot_time < (current_row.queue->>'updatedAt')::timestamptz then return 'false'::jsonb; end if;
    update solve_mesa_private.connections set queue = p_payload,
      cache_until = least(snapshot_time,clock_timestamp()) + interval '60 seconds'
      where org_id = p_org and connection_id = p_connection;
    return 'true'::jsonb;
  else raise exception 'Unrecognized Solve operation';
  end case;
end;
$function$;

create function public.solve_mesa_store_v1(
  p_op text, p_org uuid, p_connection uuid, p_version uuid default null, p_inbox text default null,
  p_channel text default null, p_token text default null, p_payload jsonb default null
) returns jsonb language sql security invoker set search_path = '' as $function$
  select solve_mesa_private.store(p_op,p_org,p_connection,p_version,p_inbox,p_channel,p_token,p_payload);
$function$;

revoke all on function solve_mesa_private.store(text,uuid,uuid,uuid,text,text,text,jsonb) from public, anon, authenticated, service_role;
revoke all on function public.solve_mesa_store_v1(text,uuid,uuid,uuid,text,text,text,jsonb) from public, anon, authenticated, service_role;
grant usage on schema solve_mesa_private to service_role;
grant execute on function solve_mesa_private.store(text,uuid,uuid,uuid,text,text,text,jsonb) to service_role;
grant execute on function public.solve_mesa_store_v1(text,uuid,uuid,uuid,text,text,text,jsonb) to service_role;
notify pgrst, 'reload schema';
commit;

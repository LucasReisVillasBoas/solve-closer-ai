-- Only the backend joins this private Broadcast namespace. Restrictive policies also
-- apply when a separate permissive policy allows ordinary authenticated channels.
create policy solve_mirror_backend_only on realtime.messages
  as restrictive for all to anon, authenticated
  using (
    not starts_with(coalesce(topic,''),'solve-mirror:v1:')
    and not starts_with(coalesce((select realtime.topic()),''),'solve-mirror:v1:')
  )
  with check (
    not starts_with(coalesce(topic,''),'solve-mirror:v1:')
    and not starts_with(coalesce((select realtime.topic()),''),'solve-mirror:v1:')
  );

create function solve_mesa_private.wake_mirror_readers()
returns trigger language plpgsql security definer set search_path = '' as $$
declare channel text;
begin
  select 'solve-mirror:v1:'||s.org_id||':'||s.connection_id||':'||s.version||':'||s.inbox_id||':'||s.channel_id
    into strict channel
    from solve_mesa_private.mirror_scopes s
    where (s.org_id,s.connection_id,s.version)=(new.org_id,new.connection_id,new.version);
  -- The RPC and its durable cursor carry the actual changes. A notification contains no
  -- customer, thread or message ID and cannot advance a reader's cursor.
  perform realtime.send('{}'::jsonb,'wake',channel,true);
  return new;
exception when others then
  -- An unavailable broadcast service must never roll back a committed change feed entry.
  raise warning 'Solve mirror notification unavailable';
  return new;
end;
$$;
revoke all on function solve_mesa_private.wake_mirror_readers() from public,anon,authenticated;
create trigger solve_wake_mirror_readers after insert on solve_mesa_private.mirror_feed
  for each row execute function solve_mesa_private.wake_mirror_readers();

begin;

-- Only the server which fetched the scoped HubSpot thread may establish this FK.
-- Verification of message history remains exclusively the mirror worker's job.
create function public.solve_mesa_context_reference_v1(
  p_org uuid, p_connection uuid, p_action text, p_input jsonb
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  scope_row solve_mesa_private.mirror_scopes%rowtype;
  portal_id text;
  thread jsonb := p_input->'thread';
  thread_id_in text := thread->>'id';
  iso_pattern constant text := '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$';
  activity_text text := coalesce(thread->>'latestMessageTimestamp',thread->>'createdAt');
  stored_raw jsonb;
  key_name text;
begin
  if p_action is distinct from 'reference' then
    raise exception 'MIRROR_ACTION' using errcode='22023';
  end if;
  -- Match the lock order of mirror_write_v1, including privacy deletion initiated
  -- by another connection/version for the same organization and HubSpot portal.
  select s.portal into portal_id from solve_mesa_private.mirror_scopes s
    where s.org_id=p_org and s.connection_id=p_connection and s.version::text=p_input->>'version'
      and s.inbox_id=p_input->>'inboxId' and s.channel_id=p_input->>'channelAccountId';
  if not found then raise insufficient_privilege using message='MIRROR_SCOPE'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_org::text||portal_id,0));
  perform 1 from solve_mesa_private.connections c where c.org_id=p_org and c.connection_id=p_connection
    and c.version::text=p_input->>'version' and c.inbox_id=p_input->>'inboxId'
    and c.channel_id=p_input->>'channelAccountId' and c.secret_id is not null for share;
  if not found then raise insufficient_privilege using message='MIRROR_SCOPE'; end if;
  select s.* into scope_row from solve_mesa_private.mirror_scopes s
    where s.org_id=p_org and s.connection_id=p_connection and s.version::text=p_input->>'version'
      and s.portal=portal_id and s.inbox_id=p_input->>'inboxId' and s.channel_id=p_input->>'channelAccountId'
    for share;
  if not found or scope_row.denied then raise insufficient_privilege using message='MIRROR_DENIED'; end if;

  if jsonb_typeof(thread) is distinct from 'object' or coalesce(thread_id_in,'') !~ '^[0-9]{1,32}$'
    or coalesce(thread->>'inboxId','') !~ '^[0-9]{1,32}$'
    or coalesce(thread->>'originalChannelAccountId','') !~ '^[0-9]{1,32}$'
    or coalesce(thread->>'status','') not in ('OPEN','CLOSED') then
    raise exception 'MIRROR_THREAD' using errcode='22023';
  end if;
  if thread->>'inboxId' is distinct from scope_row.inbox_id
    or thread->>'originalChannelAccountId' is distinct from scope_row.channel_id
    or (thread ? 'portalId' and thread->>'portalId' is distinct from scope_row.portal)
    or (p_input ? 'threadId' and p_input->>'threadId' is distinct from thread_id_in)
    or (thread ? 'archived' and thread->'archived' is distinct from 'false'::jsonb)
    or thread->>'archivedAt' is not null then
    raise insufficient_privilege using message='MIRROR_DENIED';
  end if;
  if activity_text is null then raise exception 'MIRROR_TIMESTAMP' using errcode='22023'; end if;
  foreach key_name in array array['createdAt','latestMessageTimestamp'] loop
    if thread->>key_name is not null and (thread->>key_name !~ iso_pattern
        or not pg_input_is_valid(thread->>key_name,'timestamp with time zone')) then
      raise exception 'MIRROR_TIMESTAMP' using errcode='22023';
    end if;
  end loop;
  if exists(select 1 from solve_mesa_private.mirror_erased e where e.org_id=p_org
      and e.portal=portal_id and e.thread_id=thread_id_in)
    or exists(select 1 from solve_mesa_private.mirror_exclusions e where e.version=scope_row.version
      and e.thread_id=thread_id_in) then
    raise insufficient_privilege using message='MIRROR_DENIED';
  end if;

  -- Avoid persisting names, subjects, message snippets or arbitrary upstream keys.
  stored_raw := jsonb_strip_nulls(jsonb_build_object(
    'id',thread_id_in,'inboxId',scope_row.inbox_id,'originalChannelAccountId',scope_row.channel_id,
    'status',thread->>'status','createdAt',thread->>'createdAt','latestMessageTimestamp',thread->>'latestMessageTimestamp',
    'assignedTo',case when thread->>'assignedTo' ~ '^([A-Z]-)?[0-9]{1,32}$' then thread->>'assignedTo' end));
  insert into solve_mesa_private.mirror_threads(version,thread_id,raw,row_data,activity)
    values(scope_row.version,thread_id_in,stored_raw,jsonb_build_object(
      'id',thread_id_in,'status',thread->>'status','latestMessageTimestamp',activity_text),activity_text::timestamptz)
    on conflict(version,thread_id) do nothing;
  perform 1 from solve_mesa_private.mirror_threads t where t.version=scope_row.version
    and t.thread_id=thread_id_in and not t.hidden and coalesce(t.raw->>'archived','false')='false'
    and t.raw->>'archivedAt' is null for share;
  if not found then raise insufficient_privilege using message='MIRROR_DENIED'; end if;
  return true;
end $$;

revoke all on function public.solve_mesa_context_reference_v1(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.solve_mesa_context_reference_v1(uuid,uuid,text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;

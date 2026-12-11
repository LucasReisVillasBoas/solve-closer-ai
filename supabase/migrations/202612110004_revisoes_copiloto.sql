begin;

create index copilot_versions_by_turn on solve_mesa_private.copilot_runs
  (version,thread_id,turn_key,started_at desc) where state='complete';

create function public.solve_mesa_run_review_v1(p_org uuid,p_connection uuid,p_action text,p_input jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  binding uuid := (p_input->>'version')::uuid;
  thread text := p_input->>'threadId';
  turn text := p_input->>'turn';
  reviewer text := p_input->>'actor';
  run_id_arg uuid := (p_input->>'id')::uuid;
  vote jsonb := p_input->'vote';
  previous solve_mesa_private.copilot_feedback%rowtype;
  result jsonb;
begin
  perform 1 from solve_mesa_private.connections c
    join solve_mesa_private.mirror_scopes s using(org_id,connection_id,version,inbox_id,channel_id)
    join solve_mesa_private.mirror_threads t on t.version=s.version
    where c.org_id=p_org and c.connection_id=p_connection and c.version=binding
      and c.inbox_id=p_input->>'inboxId' and c.channel_id=p_input->>'channelAccountId'
      and not s.denied and not t.hidden and t.thread_id=thread for share of c,s,t;
  if not found then raise exception 'Escopo indisponivel' using errcode='42501'; end if;
  if coalesce(turn,'') !~ '^[a-f0-9]{64}$' or nullif(reviewer,'') is null then raise exception 'Revisao invalida'; end if;

  if p_action='versions' then
    select coalesce(jsonb_agg(r.recommendation || jsonb_build_object('feedback',coalesce(f.latest,'{}'))
      order by r.started_at desc,r.id desc),'[]') into result
    from solve_mesa_private.copilot_runs r
    cross join lateral (
      select jsonb_object_agg(x.target,jsonb_build_object('reaction',x.reaction,'comment',x.comment,
        'operationId',x.operation_id,'updatedAt',x.updated_at)) as latest
      from (select distinct on(target) * from solve_mesa_private.copilot_feedback
        where version=binding and thread_id=thread and run_id=r.id and actor=reviewer
        order by target,updated_at desc,seq desc) x
    ) f where r.version=binding and r.thread_id=thread and r.turn_key=turn and r.state='complete';
    return result;
  end if;
  if p_action<>'vote_next' or vote->>'target' is distinct from 'next' then raise exception 'Acao desconhecida'; end if;
  perform 1 from solve_mesa_private.copilot_runs r where r.version=binding and r.thread_id=thread
    and r.turn_key=turn and r.id=run_id_arg and r.state='complete';
  if not found then return null; end if;
  if coalesce(vote->>'operationId','') !~ '^[A-Za-z0-9_.:-]{1,200}$' or
    (vote->>'reaction' in ('neutral','negative') and coalesce(vote->>'comment','') !~ '[^[:space:]]') then
    raise exception 'Avaliacao invalida';
  end if;
  insert into solve_mesa_private.copilot_feedback(version,thread_id,run_id,actor,target,reaction,comment,operation_id)
    values(binding,thread,run_id_arg,reviewer,'next',vote->>'reaction',btrim(vote->>'comment'),vote->>'operationId')
    on conflict(version,thread_id,run_id,actor,operation_id) do nothing;
  select * into strict previous from solve_mesa_private.copilot_feedback
    where version=binding and thread_id=thread and run_id=run_id_arg and actor=reviewer and operation_id=vote->>'operationId';
  if row(previous.target,previous.reaction,previous.comment) is distinct from row('next'::text,vote->>'reaction',btrim(vote->>'comment')) then
    raise exception 'Conflito de avaliacao' using errcode='23505';
  end if;
  return public.solve_mesa_run_v1(p_org,p_connection,'review',p_input);
end $$;

revoke all on function public.solve_mesa_run_review_v1(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.solve_mesa_run_review_v1(uuid,uuid,text,jsonb) to service_role;
commit;

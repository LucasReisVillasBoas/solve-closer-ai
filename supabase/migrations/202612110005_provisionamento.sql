begin;

-- O cadastramento é aditivo. Repetir o deploy conserva versão, vínculo e histórico.
create function public.solve_mesa_enroll_v1(p_org uuid,p_connection uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if p_org is null or p_connection is null then raise exception 'Invalid Solve scope'; end if;
  insert into solve_mesa_private.connections(org_id,connection_id)
    values(p_org,p_connection) on conflict(org_id,connection_id) do nothing;
  return true;
end $$;
revoke all on function public.solve_mesa_enroll_v1(uuid,uuid) from public,anon,authenticated;
grant execute on function public.solve_mesa_enroll_v1(uuid,uuid) to service_role;
commit;

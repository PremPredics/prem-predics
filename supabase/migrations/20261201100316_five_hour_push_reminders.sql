alter table public.pp_push_subscriptions
  add column fixture_reminder boolean not null default false,
  add column fixture_enabled_at timestamptz;

-- A registered device with either previous notification enabled gets both reminders.
update public.pp_push_subscriptions
set deadline_reminder = true,
    deadline_enabled_at = least(ended_enabled_at, deadline_enabled_at),
    fixture_reminder = true,
    fixture_enabled_at = least(ended_enabled_at, deadline_enabled_at)
where gameweek_ended or deadline_reminder;

alter table pp_notifications.events
  add column reminder_key text not null default '',
  drop constraint events_gameweek_id_kind_key,
  drop constraint events_kind_check,
  add unique (gameweek_id, kind, reminder_key),
  add check (kind in ('ended', 'deadline', 'opening', 'fixture'));

create function public.pp_push_subscribe(
  p_endpoint text, p_p256dh text, p_auth text,
  p_ended boolean, p_deadline boolean, p_fixture boolean
) returns void
language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'Sign in first'; end if;
  if p_endpoint is null or p_p256dh is null or p_auth is null
    or p_endpoint !~ '^https://(fcm[.]googleapis[.]com|updates[.]push[.]services[.]mozilla[.]com|web[.]push[.]apple[.]com|[a-zA-Z0-9-]+[.]notify[.]windows[.]com)/'
    or length(p_endpoint)>2048 or p_p256dh !~ '^[A-Za-z0-9_-]{87}=?$' or p_auth !~ '^[A-Za-z0-9_-]{22}={0,2}$'
    or p_ended is null or p_deadline is null or p_fixture is null then
    raise exception 'Invalid push subscription';
  end if;
  perform pg_advisory_xact_lock(hashtext(p_endpoint));
  if (select count(*) from public.pp_push_subscriptions where user_id=uid and endpoint<>p_endpoint)>=10 then
    raise exception 'Maximum of 10 notification devices reached';
  end if;

  insert into public.pp_push_subscriptions as existing
    (user_id, endpoint, p256dh, auth, gameweek_ended, deadline_reminder, fixture_reminder,
     ended_enabled_at, deadline_enabled_at, fixture_enabled_at)
  values
    (uid, p_endpoint, p_p256dh, p_auth, p_ended, p_deadline, p_fixture,
     case when p_ended then now() end, case when p_deadline then now() end, case when p_fixture then now() end)
  on conflict(endpoint) do update set
    user_id=uid, p256dh=excluded.p256dh, auth=excluded.auth, updated_at=now(),
    gameweek_ended=p_ended, deadline_reminder=p_deadline, fixture_reminder=p_fixture,
    ended_enabled_at=case when p_ended then
      case when existing.user_id=uid and existing.gameweek_ended then existing.ended_enabled_at else now() end end,
    deadline_enabled_at=case when p_deadline then
      case when existing.user_id=uid and existing.deadline_reminder then existing.deadline_enabled_at else now() end end,
    fixture_enabled_at=case when p_fixture then
      case when existing.user_id=uid and existing.fixture_reminder then existing.fixture_enabled_at else now() end end;
end $$;

-- Older app versions can still save without overwriting an existing match reminder choice.
create or replace function public.pp_push_subscribe(
  p_endpoint text, p_p256dh text, p_auth text, p_ended boolean, p_deadline boolean
) returns void
language sql security definer set search_path = '' as $$
  select public.pp_push_subscribe(p_endpoint, p_p256dh, p_auth, p_ended, p_deadline,
    coalesce((select fixture_reminder from public.pp_push_subscriptions
      where endpoint=p_endpoint and user_id=auth.uid() and (gameweek_ended or deadline_reminder or fixture_reminder)),
      p_ended or p_deadline));
$$;
revoke all on function public.pp_push_subscribe(text,text,text,boolean,boolean,boolean) from public,anon,authenticated;
grant execute on function public.pp_push_subscribe(text,text,text,boolean,boolean,boolean) to authenticated;

-- A shared opening deadline has one notification. Distinct lock times have their own
-- events, including custom lock times and any simultaneous opening fixtures.
create view pp_notifications.due_reminder_targets as
with opening as (
  select d.season_id, d.gameweek_id, d.gameweek_number, d.star_man_locks_at,
    d.first_fixture_kickoff_at
  from public.gameweek_deadlines d
  join public.seasons s on s.id=d.season_id and s.is_active
  where d.first_fixture_kickoff_at>now()
    and exists(select 1 from public.fixtures f where f.gameweek_id=d.gameweek_id
      and f.kickoff_at=d.first_fixture_kickoff_at and f.status='scheduled')
), targets as (
  select o.season_id, o.gameweek_id, o.gameweek_number, 'opening'::text as kind,
    o.star_man_locks_at as reference_at, null::uuid as fixture_id, o.star_man_locks_at as locks_at
  from opening o
  union all
  select o.season_id, o.gameweek_id, o.gameweek_number, 'opening',
    f.prediction_locks_at, f.id, f.prediction_locks_at
  from opening o join public.fixtures f on f.gameweek_id=o.gameweek_id
    and f.kickoff_at=o.first_fixture_kickoff_at and f.status='scheduled'
  union all
  select f.season_id, f.gameweek_id, g.number, 'fixture', f.kickoff_at, f.id, f.prediction_locks_at
  from public.fixtures f join public.gameweeks g on g.id=f.gameweek_id
  join public.seasons s on s.id=f.season_id and s.is_active
  where f.status='scheduled' and f.kickoff_at between now() and now()+interval '5 hours'
)
select season_id, gameweek_id, gameweek_number, kind, fixture_id, reference_at,
  case when kind='fixture' then fixture_id::text || '/' else '' end
    || extract(epoch from reference_at)::text as reminder_key,
  reference_at-interval '5 hours' as occurred_at,
  least(locks_at, reference_at-interval '4 hours 45 minutes') as expires_at
from targets
where now()>=reference_at-interval '5 hours'
  and now()<least(locks_at, reference_at-interval '4 hours 45 minutes');

-- Use the same primary/forced/deleted prediction rules as the league's action indicator.
create function pp_notifications.prediction_missing(p_league uuid, p_user uuid, p_fixture uuid)
returns boolean language sql stable set search_path = '' as $$
  select not exists (
    select 1 from public.predictions p where p.competition_id=p_league and p.user_id=p_user
      and p.fixture_id=p_fixture and p.prediction_slot='primary'
    union all
    select 1 from public.curse_hated_forced_predictions p where p.competition_id=p_league and p.target_user_id=p_user
      and p.fixture_id=p_fixture
    union all
    select 1 from public.curse_gambler_rolls p where p.competition_id=p_league and p.target_user_id=p_user
      and p.fixture_id=p_fixture
    union all
    select 1 from public.active_card_effects a join public.card_definitions c on c.id=a.card_id
    where a.competition_id=p_league and a.target_user_id=p_user and a.fixture_id=p_fixture
      and a.status='active' and c.effect_key='curse_deleted_match'
  );
$$;

create function pp_notifications.recipient_body(e pp_notifications.events, p_user uuid)
returns text language sql stable set search_path = '' as $$
  with leagues as materialized (
    select c.id from public.competition_members m
    join public.competitions c on c.id=m.competition_id and c.season_id=e.season_id
    join public.gameweeks g on g.id=c.starts_gameweek_id and g.number<=e.gameweek_number
    where m.user_id=p_user and m.joined_at<=e.occurred_at
  ), missing as (
    select
      bool_or(t.fixture_id is null and not exists (
        select 1 from public.star_man_picks p where p.competition_id=l.id and p.user_id=p_user
          and p.gameweek_id=e.gameweek_id and p.pick_slot='primary'
      )) as star_man,
      bool_or(t.fixture_id is null and exists (
        select 1 from public.game_card_rounds r
        join public.gameweeks start_gw on start_gw.id=r.start_gameweek_id
        join public.gameweeks end_gw on end_gw.id=r.end_gameweek_id
        where r.competition_id=l.id and r.season_id=e.season_id and r.status in ('active','scheduled')
          and e.gameweek_number between start_gw.number and end_gw.number
          and not exists(select 1 from public.game_card_predictions p
            where p.round_id=r.id and p.gameweek_id=e.gameweek_id and p.user_id=p_user)
      )) as game_card,
      bool_or(t.fixture_id is not null and pp_notifications.prediction_missing(l.id,p_user,t.fixture_id)) as prediction,
      max(t.fixture_id::text)::uuid as fixture_id
    from pp_notifications.due_reminder_targets t cross join leagues l
    where t.gameweek_id=e.gameweek_id and t.kind=e.kind and t.reminder_key=e.reminder_key
  )
  select case
    when e.kind='ended' and exists(select 1 from leagues) then e.body
    when e.kind='opening' and (m.star_man or m.game_card or m.prediction) then
      format('Gameweek %s: Submit %s before the opening deadline.',
        e.gameweek_number, concat_ws(', ',
          case when m.star_man then 'Star Man' end,
          case when m.game_card then 'Game Card' end,
          case when m.prediction then 'opening match predictions' end))
    when e.kind='fixture' and m.prediction then (
      select format('%s v %s kicks off soon. Submit your prediction before it locks.', home.name, away.name)
      from public.fixtures f join public.teams home on home.id=f.home_team_id
      join public.teams away on away.id=f.away_team_id where f.id=m.fixture_id
    )
  end from missing m;
$$;

create function pp_notifications.subscribed_for(e pp_notifications.events, p public.pp_push_subscriptions)
returns boolean language sql stable set search_path = '' as $$
  select case e.kind
    when 'ended' then p.gameweek_ended and p.ended_enabled_at<=e.occurred_at
    when 'opening' then p.deadline_reminder and p.deadline_enabled_at<=e.occurred_at
    when 'fixture' then p.fixture_reminder and p.fixture_enabled_at<=e.occurred_at
    else false
  end;
$$;

create or replace function pp_notifications.collect_events() returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into pp_notifications.events(season_id,gameweek_id,gameweek_number,kind,occurred_at,expires_at,body)
  select g.season_id,g.id,g.number,'ended',max(f.updated_at),max(f.updated_at)+interval '24 hours',
    format('Gameweek %s has ended! Check out results and do your Prem Predics for next week!',g.number)
  from public.gameweeks g join public.seasons s on s.id=g.season_id and s.is_active
  join public.fixtures f on f.gameweek_id=g.id and f.status<>'postponed'
  group by g.season_id,g.id,g.number
  having bool_and(f.status='final') and max(f.updated_at)>=(select enabled_at from pp_notifications.config where singleton)
    and max(f.updated_at)>now()-interval '24 hours'
  on conflict(gameweek_id,kind,reminder_key) do nothing;

  insert into pp_notifications.events(season_id,gameweek_id,gameweek_number,kind,reminder_key,occurred_at,expires_at,body)
  select season_id,gameweek_id,gameweek_number,kind,reminder_key,occurred_at,max(expires_at),''
  from pp_notifications.due_reminder_targets
  group by season_id,gameweek_id,gameweek_number,kind,reminder_key,occurred_at
  on conflict(gameweek_id,kind,reminder_key) do nothing;

  insert into pp_notifications.deliveries(event_id,subscription_id,user_id)
  select e.id,p.id,p.user_id from pp_notifications.events e
  join public.pp_push_subscriptions p on pp_notifications.subscribed_for(e,p)
  where e.expires_at>now() and pp_notifications.recipient_body(e,p.user_id) is not null
  on conflict(event_id,subscription_id) do nothing;
end $$;

create or replace function public.pp_push_claim() returns jsonb
language sql security definer set search_path = '' as $$
  with picked as (
    select d.id, reminder.body from pp_notifications.deliveries d
    join pp_notifications.events e on e.id=d.event_id
    join public.pp_push_subscriptions p on p.id=d.subscription_id and p.user_id=d.user_id
    cross join lateral (select pp_notifications.recipient_body(e,d.user_id) as body offset 0) reminder
    where d.status in ('pending','sending') and d.next_attempt_at<=now()
      and d.attempts<5 and e.expires_at>now() and pp_notifications.subscribed_for(e,p)
      and reminder.body is not null
    order by d.next_attempt_at, d.id limit 30 for update of d skip locked
  ), claimed as (
    update pp_notifications.deliveries d set status='sending',attempts=attempts+1,next_attempt_at=now()+interval '5 minutes'
    from picked where d.id=picked.id returning d.*, picked.body
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'subscriptionId',p.id,'endpoint',p.endpoint,
    'keys',jsonb_build_object('p256dh',p.p256dh,'auth',p.auth),
    'expiresAt',e.expires_at,'payload',jsonb_build_object('title','Prem Predics','body',d.body,'tag',e.id,'url','/index.html'))),'[]'::jsonb)
  from claimed d join pp_notifications.events e on e.id=d.event_id
  join public.pp_push_subscriptions p on p.id=d.subscription_id;
$$;

create or replace function public.pp_push_finish(p_id uuid,p_status integer) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update pp_notifications.deliveries set
    status=case when p_status between 200 and 299 then 'sent' when p_status in (400,404,410) or attempts>=5 then 'failed' else 'pending' end,
    sent_at=case when p_status between 200 and 299 then now() end,last_status=p_status,
    next_attempt_at=now()+interval '2 minutes'*greatest(attempts,1)
    where id=p_id;
  if p_status in (404,410) then
    update public.pp_push_subscriptions p set gameweek_ended=false,deadline_reminder=false,fixture_reminder=false
    from pp_notifications.deliveries d
    where d.id=p_id and p.id=d.subscription_id and p.user_id=d.user_id;
  end if;
end $$;

revoke all on pp_notifications.due_reminder_targets from public,anon,authenticated;
revoke all on all functions in schema pp_notifications from public,anon,authenticated;
notify pgrst, 'reload schema';

alter table pp_notifications.events
  drop constraint events_kind_check,
  add check (kind in ('ended', 'deadline', 'opening', 'fixture', 'curse'));

create or replace view pp_notifications.due_reminder_targets as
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
  -- Regular curses lock 24 hours before the first non-postponed kick-off.
  select o.season_id, o.gameweek_id, o.gameweek_number, 'curse',
    o.first_fixture_kickoff_at - interval '24 hours', null::uuid,
    o.first_fixture_kickoff_at - interval '24 hours'
  from opening o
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

create or replace function pp_notifications.recipient_body(e pp_notifications.events, p_user uuid)
returns text language sql stable set search_path = '' as $$
  select case when e.kind='curse' then (
    select format('Gameweek %s: Play your curse cards on your opponents before the %s UK deadline!',
      e.gameweek_number, to_char(t.reference_at at time zone 'Europe/London','HH24:MI'))
    from pp_notifications.due_reminder_targets t
    where t.gameweek_id=e.gameweek_id and t.kind=e.kind and t.reminder_key=e.reminder_key
  ) else (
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
  end from missing m
  ) end;
$$;

create or replace function pp_notifications.subscribed_for(e pp_notifications.events, p public.pp_push_subscriptions)
returns boolean language sql stable set search_path = '' as $$
  select case e.kind
    when 'curse' then
      (p.gameweek_ended and p.ended_enabled_at<=e.occurred_at)
      or (p.deadline_reminder and p.deadline_enabled_at<=e.occurred_at)
      or (p.fixture_reminder and p.fixture_enabled_at<=e.occurred_at)
    when 'ended' then p.gameweek_ended and p.ended_enabled_at<=e.occurred_at
    when 'opening' then p.deadline_reminder and p.deadline_enabled_at<=e.occurred_at
    when 'fixture' then p.fixture_reminder and p.fixture_enabled_at<=e.occurred_at
    else false
  end;
$$;

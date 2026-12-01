alter table public.site_theme_settings
  add column winter_enabled boolean not null default false,
  add constraint one_seasonal_theme check (not (halloween_enabled and winter_enabled));

grant update (winter_enabled) on public.site_theme_settings to authenticated;
notify pgrst, 'reload schema';

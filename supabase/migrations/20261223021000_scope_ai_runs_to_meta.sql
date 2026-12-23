-- A historical run cannot safely be assigned to whichever account is connected today.
alter table public.ai_analysis_runs
  add column if not exists meta_app_id text,
  add column if not exists meta_account_id text;

create index if not exists ai_runs_workspace_meta_created_idx
  on public.ai_analysis_runs (workspace_id, meta_app_id, meta_account_id, created_at desc);

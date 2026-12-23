-- Legacy connections have no known issuer. Preserve them until successful reauthorization.
alter table public.meta_connections add column if not exists meta_app_id text;

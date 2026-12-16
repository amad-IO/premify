insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('payment-proofs', 'payment-proofs', false, 4194304, array['image/jpeg', 'image/png', 'image/webp']);

alter table public.orders
  add column proof_status text not null default 'none'
    check (proof_status in ('none', 'checking', 'matched', 'review', 'failed')),
  add column proof_attempts integer not null default 0 check (proof_attempts between 0 and 3),
  add column proof_checked_at timestamptz,
  add column proof_path text,
  add column proof_details jsonb;

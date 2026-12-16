create table public.products (
  id text primary key,
  name text not null,
  price integer not null check (price > 0),
  active boolean not null default true
);

insert into public.products (id, name, price) values
  ('chatgpt', 'ChatGPT Plus', 85000),
  ('claude', 'Claude Pro', 99000),
  ('gemini', 'Gemini Advanced', 79000),
  ('canva', 'Canva Pro', 35000),
  ('capcut', 'CapCut Pro', 45000),
  ('notion', 'Notion Plus', 55000);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null unique,
  request_items jsonb not null,
  items jsonb not null,
  email text not null,
  whatsapp text not null,
  subtotal bigint not null check (subtotal > 0),
  unique_code integer not null check (unique_code between 1 and 999),
  payable_amount bigint generated always as (subtotal + unique_code) stored,
  status text not null default 'pending' check (status in ('pending', 'paid', 'cancelled')),
  paid_at timestamptz,
  payment_reference text unique,
  confirmed_by uuid,
  created_at timestamptz not null default now(),
  check ((status = 'paid') = (paid_at is not null and payment_reference is not null and confirmed_by is not null))
);

create unique index orders_pending_payable_amount on public.orders (payable_amount) where status = 'pending';
create index orders_created_at on public.orders (created_at desc, id desc);

alter table public.products enable row level security;
alter table public.orders enable row level security;
revoke all on public.products, public.orders from anon, authenticated;
grant select on public.products to service_role;
grant select, insert, update on public.orders to service_role;

create function public.create_premify_order(
  p_request_id uuid, p_items jsonb, p_email text, p_whatsapp text, p_expected_subtotal bigint
) returns public.orders
language plpgsql
set search_path = ''
as $$
declare
  result public.orders;
  order_items jsonb;
  order_subtotal bigint;
  code integer;
  first_code integer := floor(random() * 999)::integer;
  matched_count integer;
begin
  -- Serialize amount allocation across all checkouts, including overlapping price ranges.
  perform pg_advisory_xact_lock(705332851);
  select * into result from public.orders where request_id = p_request_id;
  if found then
    if (result.request_items, result.email, result.whatsapp, result.subtotal)
        is distinct from (p_items, p_email, p_whatsapp, p_expected_subtotal) then
      raise sqlstate 'PT409' using message = 'Checkout sudah digunakan dengan rincian berbeda.';
    end if;
    return result;
  end if;

  select jsonb_agg(jsonb_build_object(
      'id', product.id, 'name', product.name, 'quantity', requested.quantity, 'unitPrice', product.price
    ) order by product.id),
    sum(product.price::bigint * requested.quantity), count(*)
  into order_items, order_subtotal, matched_count
  from jsonb_to_recordset(p_items) as requested(id text, quantity integer)
  join public.products product on product.id = requested.id and product.active
  where requested.quantity between 1 and 99;

  if matched_count = 0 or matched_count <> jsonb_array_length(p_items) then
    raise sqlstate 'PT400' using message = 'Produk atau jumlah pesanan tidak tersedia.';
  end if;
  if order_subtotal is distinct from p_expected_subtotal then
    raise sqlstate 'PT409' using message = 'Harga katalog berubah. Hubungi admin sebelum melanjutkan.';
  end if;

  select candidate into code
  from generate_series(0, 998) as offset_code
  cross join lateral (select ((first_code + offset_code) % 999) + 1 as candidate) candidates
  where not exists (
    select 1 from public.orders where status = 'pending' and payable_amount = order_subtotal + candidate
  )
  order by offset_code limit 1;
  if code is null then
    raise sqlstate 'PT409' using message = 'Nominal pembayaran sedang penuh. Coba lagi nanti.';
  end if;

  insert into public.orders (request_id, request_items, items, email, whatsapp, subtotal, unique_code)
  values (p_request_id, p_items, order_items, p_email, p_whatsapp, order_subtotal, code)
  returning * into result;
  return result;
end;
$$;

revoke all on function public.create_premify_order(uuid, jsonb, text, text, bigint) from public, anon, authenticated;
grant execute on function public.create_premify_order(uuid, jsonb, text, text, bigint) to service_role;

create table public.categories (
  id text primary key check (id ~ '^[a-z0-9-]{1,40}$'),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  description text not null default '' check (char_length(description) <= 140)
);

create unique index categories_name_unique on public.categories (lower(name));
alter table public.categories enable row level security;
revoke all on public.categories from anon, authenticated;
grant select, insert, update on public.categories to service_role;
grant insert, update on public.products to service_role;

insert into public.categories (id, name, description) values
  ('ai', 'AI', 'Asisten dan riset'),
  ('desain', 'Desain', 'Konten dan video'),
  ('produktivitas', 'Produktivitas', 'Catatan dan proyek');

alter table public.products
  add column category_id text references public.categories (id),
  add column description text not null default '' check (char_length(description) <= 500),
  add column mark text not null default '✦',
  add column color text not null default 'gray';

update public.products as product
set category_id = seed.category_id, description = seed.description, mark = seed.mark, color = seed.color
from (values
  ('chatgpt', 'ai', 'Asisten AI untuk menulis, belajar, dan menyelesaikan pekerjaan sehari-hari.', '✳', 'mint'),
  ('claude', 'ai', 'Bantu riset, analisis dokumen, dan penulisan dengan asisten AI dari Anthropic.', '✷', 'peach'),
  ('gemini', 'ai', 'Asisten AI dari Google untuk menggali ide dan mengolah informasi.', '✦', 'blue'),
  ('canva', 'desain', 'Buat presentasi dan konten visual dengan koleksi templat dan aset premium.', 'C', 'lavender'),
  ('capcut', 'desain', 'Edit video dengan efek, transisi, dan fitur kreatif untuk kontenmu.', '✣', 'gray'),
  ('notion', 'produktivitas', 'Atur catatan, proyek, dan pekerjaan tim di satu ruang kerja.', 'N', 'yellow')
) as seed (id, category_id, description, mark, color)
where product.id = seed.id;

insert into public.categories (id, name)
select 'lainnya', 'Lainnya' where exists (select 1 from public.products where category_id is null);

update public.products set category_id = 'lainnya' where category_id is null;
alter table public.products alter column category_id set not null;
create index products_category_id_idx on public.products (category_id);

create function public.get_premify_catalog(p_include_inactive boolean)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'categories', coalesce((
      select jsonb_agg(to_jsonb(category) order by category.name, category.id)
      from public.categories as category
    ), '[]'::jsonb),
    'products', coalesce((
      select jsonb_agg(to_jsonb(product) order by category.name, product.name, product.id)
      from public.products as product
      join public.categories as category on category.id = product.category_id
      where product.active or p_include_inactive
    ), '[]'::jsonb)
  );
$$;

revoke all on function public.get_premify_catalog(boolean) from public, anon, authenticated;
grant execute on function public.get_premify_catalog(boolean) to service_role;


-- Validate the displayed unit prices in the same snapshot used to price the order.
create or replace function public.create_premify_order(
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
  max_unique_code constant integer := 235;
  first_code integer := floor(random() * max_unique_code)::integer;
  matched_count integer;
  matching_prices boolean;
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
    sum(product.price::bigint * requested.quantity), count(*), bool_and(requested."unitPrice" is null or requested."unitPrice" = product.price)
  into order_items, order_subtotal, matched_count, matching_prices
  from jsonb_to_recordset(p_items) as requested(id text, quantity integer, "unitPrice" integer)
  join public.products product on product.id = requested.id and product.active
  where requested.quantity between 1 and 99;

  if matched_count = 0 or matched_count <> jsonb_array_length(p_items) then
    raise sqlstate 'PT400' using message = 'Produk atau jumlah pesanan tidak tersedia.';
  end if;
  if not matching_prices or order_subtotal is distinct from p_expected_subtotal then
    raise sqlstate 'PT409' using message = 'Harga katalog berubah. Hubungi admin sebelum melanjutkan.';
  end if;

  select candidate into code
  from generate_series(0, max_unique_code - 1) as offset_code
  cross join lateral (select ((first_code + offset_code) % max_unique_code) + 1 as candidate) candidates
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

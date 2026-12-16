-- Keep previously issued amounts valid while limiting new allocations.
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

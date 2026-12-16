alter table public.products
  add column image_path text,
  add constraint products_image_path_check check (
    image_path is null or (
      split_part(image_path, '/', 1) = id
      and image_path ~ '^[a-z0-9-]{1,40}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]webp$'
    )
  );

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-images', 'product-images', true, 1048576, array['image/webp']);

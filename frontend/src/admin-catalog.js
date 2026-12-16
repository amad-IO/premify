import folder from 'lucide-static/icons/folder-open.svg?raw'
import pencil from 'lucide-static/icons/pencil.svg?raw'
import plus from 'lucide-static/icons/plus.svg?raw'
import { productImageUrl } from './supabase-api.js'
import './admin-catalog.css'

const catalogIcon = (art) => `<span class="admin-catalog-icon" aria-hidden="true">${art}</span>`

function catalogForm({ entry, noun, productSection, categories, escape }) {
  const image = productImageUrl(entry?.image_path)
  return `<form id="admin-catalog-form" class="admin-catalog-form" aria-labelledby="catalog-form-title">
    <header class="catalog-form-header">
      <span class="catalog-thumbnail catalog-thumbnail-category">${catalogIcon(entry ? pencil : plus)}</span>
      <h3 id="catalog-form-title">${entry ? 'Edit' : 'Tambah'} ${noun}</h3>
    </header>
    <div class="catalog-form-body">
      <label>Nama ${noun}<input name="name" required maxlength="80" value="${escape(entry?.name ?? '')}"></label>
      ${productSection ? `<div class="admin-catalog-fields">
        <label>Kategori<select name="category_id" required>
          <option value="">Pilih kategori</option>
          ${categories.map((item) => `<option value="${escape(item.id)}" ${entry?.category_id === item.id ? 'selected' : ''}>${escape(item.name)}</option>`).join('')}
        </select></label>
        <label>Harga bulanan (Rp)<input name="price" required type="number" min="1" max="2147483647" step="1" value="${entry?.price ?? ''}"></label>
      </div>
      <fieldset class="catalog-image-field">
        <legend>Foto produk</legend>
        <div class="catalog-image-preview">
          <span aria-hidden="true">${escape(entry?.mark || '✦')}</span>
          <img data-product-preview data-current-photo="${escape(image)}" ${image ? `src="${escape(image)}"` : 'hidden'} alt="Pratinjau foto produk">
        </div>
        <div class="catalog-image-input">
          <label for="catalog-product-image">Pilih gambar</label>
          <input id="catalog-product-image" type="file" accept="image/*,.heic,.heif,.tif,.tiff,.bmp,.ico,.svg" aria-describedby="catalog-image-help">
          <small id="catalog-image-help">Maks. 20 MB. Foto dikompres otomatis ke WebP sebelum disimpan.</small>
          ${image ? '<label class="catalog-image-remove"><input type="checkbox" name="removeImage"> Hapus foto saat menyimpan</label>' : ''}
          <p class="catalog-image-status" role="status"></p>
        </div>
      </fieldset>` : ''}
      <label>Deskripsi<textarea name="description" rows="3" maxlength="${productSection ? 500 : 140}">${escape(entry?.description ?? '')}</textarea></label>
    </div>
    <footer class="catalog-form-footer">
      <button type="button" class="admin-catalog-button" id="admin-catalog-cancel">Batal</button>
      <button type="submit" class="admin-catalog-button catalog-primary">Simpan ${noun}</button>
    </footer>
  </form>`
}

function productCard({ item, categoryNames, escape, price }) {
  const name = escape(item.name)
  const id = escape(item.id)
  const visibilityAction = item.active ? 'Nonaktifkan' : 'Aktifkan'
  const image = productImageUrl(item.image_path)
  return `<li class="admin-product-card">
    <div class="admin-product-art ${escape(item.color || 'gray')}">
      <span aria-hidden="true">${escape(item.mark || item.name.trim().slice(0, 1))}</span>
      ${image ? `<img class="product-photo" src="${escape(image)}" alt="" loading="lazy" decoding="async">` : ''}
      <span class="admin-product-status ${item.active ? 'is-active' : ''}">${item.active ? 'Aktif' : 'Nonaktif'}</span>
    </div>
    <div class="admin-product-info">
      <span class="catalog-category-label">${escape(categoryNames.get(item.category_id) || '—')}</span>
      <h4>${name}</h4>
      <p><strong>${price(item)}</strong><small> / bulan</small></p>
    </div>
    <div class="admin-catalog-actions">
      <button type="button" class="admin-catalog-button" data-catalog-edit="${id}" aria-label="Edit ${name}">${catalogIcon(pencil)} Edit</button>
      <button type="button" class="admin-catalog-button catalog-toggle ${item.active ? '' : 'catalog-enable'}" data-catalog-toggle="${id}" data-active="${!item.active}" aria-label="${visibilityAction} ${name}">${visibilityAction}</button>
    </div>
  </li>`
}

function categoryRow({ item, productCounts, escape }) {
  const name = escape(item.name)
  return `<tr class="admin-catalog-row" role="row">
    <td class="catalog-name-cell" role="cell">
      <div class="catalog-item">
        <span class="catalog-thumbnail catalog-thumbnail-category" aria-hidden="true">${catalogIcon(folder)}</span>
        <span class="catalog-item-name">${name}</span>
      </div>
    </td>
    <td class="catalog-description-cell" role="cell">${escape(item.description || '—')}</td>
    <td class="catalog-count-cell" role="cell">${productCounts.get(item.id) || 0} produk</td>
    <td class="catalog-action-cell" role="cell">
      <div class="admin-catalog-actions">
        <button type="button" class="admin-catalog-button" data-catalog-edit="${escape(item.id)}" aria-label="Edit ${name}">${catalogIcon(pencil)} Edit</button>
      </div>
    </td>
  </tr>`
}

export function adminCatalogPage(section, catalog, editing, escape, price) {
  const productSection = section === 'products'
  const noun = productSection ? 'produk' : 'kategori'
  const title = productSection ? 'Produk' : 'Kategori'
  const description = productSection
    ? 'Kelola harga langganan dan produk yang tampil di toko.'
    : 'Atur pengelompokan produk di katalog toko.'
  const heading = `<div class="admin-catalog-heading">
    <div><h2 id="admin-catalog-title">${title}</h2><p>${description}</p></div>
    ${catalog ? `<button class="admin-catalog-button catalog-primary" type="button" id="admin-catalog-add">${catalogIcon(plus)} Tambah ${noun}</button>` : ''}
  </div>`
  if (!catalog) return `<section class="admin-catalog" aria-labelledby="admin-catalog-title">
    ${heading}
    <div class="catalog-empty"><button type="button" class="admin-catalog-button" id="admin-catalog-refresh">Muat ulang</button></div>
  </section>`

  const entries = catalog[section]
  const entry = entries.find((item) => item.id === editing?.id)
  const categoryNames = new Map(catalog.categories.map((item) => [item.id, item.name]))
  const productCounts = new Map()
  if (!productSection) {
    for (const item of catalog.products) productCounts.set(item.category_id, (productCounts.get(item.category_id) || 0) + 1)
  }
  let list = `<div class="catalog-empty"><p>Belum ada ${noun}.</p></div>`
  if (entries.length && productSection) {
    list = `<ul class="admin-product-grid" aria-labelledby="catalog-list-title">
      ${entries.map((item) => productCard({ item, categoryNames, escape, price })).join('')}
    </ul>`
  } else if (entries.length) {
    const columns = ['Nama kategori', 'Deskripsi', 'Produk', 'Tindakan']
    list = `<table class="catalog-table" role="table" aria-labelledby="catalog-list-title">
      <thead role="rowgroup"><tr role="row">${columns.map((label) => `<th scope="col" role="columnheader">${label}</th>`).join('')}</tr></thead>
      <tbody role="rowgroup">${entries.map((item) => categoryRow({ item, productCounts, escape })).join('')}</tbody>
    </table>`
  }
  return `<section class="admin-catalog" aria-labelledby="admin-catalog-title">
    ${heading}
    ${editing ? catalogForm({ entry, noun, productSection, categories: catalog.categories, escape }) : ''}
    <div class="${productSection ? 'admin-products' : 'admin-catalog-surface'}">
      <div class="admin-catalog-list-heading"><h3 id="catalog-list-title">Daftar ${noun}</h3><span>${entries.length} ${noun}</span></div>
      ${list}
    </div>
  </section>`
}

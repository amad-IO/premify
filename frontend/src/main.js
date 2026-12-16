import '@fontsource-variable/inter'
import './style.css'
import './admin-dashboard.css'
import { icon } from './icons.js'
import { qrisPayload, qrisImage } from './qris.js'
import { apiKeyUsage, orderRequest, paymentProofUrl, productImageUrl, saveProductWithImage, supabaseConfigured, uploadPaymentProof } from './supabase-api.js'
import { adminCatalogPage } from './admin-catalog.js'

const app = document.querySelector('#app')
const adminRoute = '#*H'
const premifyLogo = '/Logo%20Premify.svg'
const rupiah = new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 })
const orderStatuses = { pending: 'Menunggu pembayaran', paid: 'Dibayar', cancelled: 'Dibatalkan' }
const maxQuantity = 99
let trackedOrder
let trackingError = ''
let trackingVersion = 0
let trackingTimer
const trackingInterval = 5000
const proofCheckoutTokens = new Map()
let checkoutAttempt
let checkoutBusy = false
let adminToken
let adminChallenge
let adminOrders = []
let adminOrdersLoaded = false
let adminOffset = 0
let adminHasMore = false
let adminSection = 'orders'
let adminCatalog
let adminCatalogVersion = 0
let catalogEditing
let catalogSaving = false
const catalogImageDrafts = new WeakMap()
let products = []
let categories = []
let catalogState = 'idle'
let catalogRequest
let cartCatalogNotice = ''
const cartKey = 'aipremium-cart'
const wishlistKey = 'aipremium-wishlist'
const cart = loadCart()
const wishlist = loadProductSet(wishlistKey)
let toastTimer
let introTypingFrame
const dialogIds = {
  'open-cart': 'cart-dialog',
  'open-wishlist': 'wishlist-dialog',
  'open-menu': 'menu-dialog',
}
let category = 'Semua'
let query = ''
let tracking = ''
try { tracking = sessionStorage.getItem('premify-order-code') || '' } catch { /* Optional on refresh. */ }
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char])
const badge = (product) => `<span class="mark ${escapeHtml(product.color)}" aria-hidden="true">${escapeHtml(product.mark)}</span>`
const productArt = (product) => {
  const src = productImageUrl(product.image_path)
  return badge(product) + (src ? `<img class="product-photo" src="${escapeHtml(src)}" alt="" loading="lazy" decoding="async">` : '')
}
const price = (product) => rupiah.format(product.price)
const validProductId = (id) => typeof id === 'string' && /^[a-z0-9-]{1,40}$/.test(id)

function loadProductSet(key) {
  try {
    const ids = JSON.parse(localStorage.getItem(key))
    if (Array.isArray(ids)) return new Set(ids.filter(validProductId))
  } catch {
    // This session can continue without browser storage.
  }
  return new Set()
}

function loadCart() {
  const entries = new Map()
  try {
    const saved = JSON.parse(localStorage.getItem(cartKey))
    if (!Array.isArray(saved)) return entries
    for (const item of saved) {
      const [id, quantity] = Array.isArray(item) ? item : [item, 1]
      if (validProductId(id) && Number.isSafeInteger(quantity) && quantity > 0) {
        entries.set(id, Math.min(quantity, maxQuantity))
      }
    }
  } catch {
    // The cart can still be used without browser storage.
  }
  return entries
}

function persistProductSet(key, collection) {
  try {
    localStorage.setItem(key, JSON.stringify([...collection]))
  } catch {
    // Product selections remain available for the current session.
  }
}

const categoryStyles = {
  ai: 'mint',
  desain: 'lavender',
  produktivitas: 'peach',
}

function categoryCards() {
  return categories.map((item) => {
    const color = Object.hasOwn(categoryStyles, item.id) ? categoryStyles[item.id] : ''
    return `<a class="category-card" href="#katalog" data-category-link="${escapeHtml(item.id)}">
      <div class="category-art ${color ? `category-${item.id} ${color}` : 'gray'}">${color
        ? '<img src="/images/categories.webp" alt="" width="1260" height="840" loading="lazy">'
        : icon('grid')}</div>
      <div class="category-info"><div><h3>${escapeHtml(item.name)}</h3><small>${escapeHtml(item.description)}</small></div><span aria-hidden="true">↗</span></div>
    </a>`
  }).join('')
}

function categoryChips() {
  return [{ id: 'Semua', name: 'Semua' }, ...categories].map((item) =>
    `<button data-category="${escapeHtml(item.id)}" aria-pressed="${item.id === category}">${escapeHtml(item.name)}</button>`).join('')
}

async function loadCatalog() {
  if (catalogRequest) return catalogRequest
  if (catalogState !== 'ready') catalogState = 'loading'
  catalogRequest = (async () => {
    try {
      const data = await orderRequest('catalog')
      categories = data.categories
      const names = new Map(categories.map((item) => [item.id, item.name]))
      products = data.products.map((item) => ({ ...item, category: names.get(item.category_id) || '' }))
      const activeIds = new Set(products.map((item) => item.id))
      let removed = false
      for (const id of cart.keys()) {
        if (!activeIds.has(id)) {
          cart.delete(id)
          removed = true
        }
      }
      if (removed) {
        cartCatalogNotice = 'Produk yang sudah tidak tersedia telah dikeluarkan dari keranjang.'
        persistProductSet(cartKey, cart)
      }
      catalogState = 'ready'
      refreshCatalogView()
    } catch (error) {
      if (catalogState === 'loading') {
        catalogState = 'error'
        refreshCatalogView()
      }
      throw error
    } finally {
      catalogRequest = undefined
    }
  })()
  return catalogRequest
}

function refreshCatalogView() {
  const categoryGrid = app.querySelector('.category-grid')
  if (categoryGrid) {
    categoryGrid.innerHTML = categoryCards()
    app.querySelector('.chips').innerHTML = categoryChips()
    refreshProducts()
  }
  if (app.querySelector('#cart-count')) updateCartButton()
  if (app.querySelector('#wishlist-dialog[open]')) refreshWishlist()
  if (!checkoutBusy && app.querySelector('#cart-dialog[open]') && !app.querySelector('#checkout-form')) refreshCart()
}

function cartLabel(product, selected, quick) {
  if (quick) return selected ? `Di keranjang. Hapus ${product.name}` : `Tambah cepat ${product.name} ke keranjang`
  return selected ? `Hapus ${product.name} dari keranjang` : `Tambah ${product.name} ke keranjang`
}

function cartButtonContent(selected, quick) {
  if (quick) return selected ? 'Di keranjang' : 'Tambah cepat'
  return icon(selected ? 'check' : 'shoppingCart')
}

function cartToggle(product, quick = false) {
  const selected = cart.has(product.id)
  return `<button class="${quick ? 'quick-add' : 'add'}" data-add="${escapeHtml(product.id)}" ${quick ? 'data-quick' : ''} aria-pressed="${selected}" aria-label="${escapeHtml(cartLabel(product, selected, quick))}">${cartButtonContent(selected, quick)}</button>`
}

function wishlistLabel(product, selected) {
  return selected ? `Hapus ${product.name} dari favorit` : `Simpan ${product.name} ke favorit`
}

function wishlistToggle(product) {
  const selected = wishlist.has(product.id)
  return `<button class="wishlist-toggle icon-button" data-wishlist="${escapeHtml(product.id)}" aria-pressed="${selected}" aria-label="${escapeHtml(wishlistLabel(product, selected))}">${icon('heart')}</button>`
}

function matchingProducts(value) {
  const term = value.trim().toLowerCase()
  return products.filter((product) => `${product.name} ${product.category}`.toLowerCase().includes(term))
}

function productCards() {
  if (catalogState === 'error') return '<div class="empty" role="status">Katalog belum bisa dimuat. <button class="text-button" data-catalog-retry>Muat ulang</button></div>'
  if (catalogState !== 'ready') return '<p class="empty">Memuat katalog…</p>'
  const visible = matchingProducts(query).filter((product) => category === 'Semua' || product.category_id === category)
  return visible.length ? visible.map((product) => `
    <article class="card">
      <div class="product-art ${escapeHtml(product.color)}">${productArt(product)}<span class="tag">${escapeHtml(product.category)}</span>${wishlistToggle(product)}</div>
      <div class="card-info">
        <h3>${escapeHtml(product.name)}</h3>
        <p>${escapeHtml(product.description)}</p>
        <div class="card-bottom">
          <div><strong>${price(product)}</strong><small> / bulan</small></div>
          ${cartToggle(product)}
        </div>
      </div>
    </article>`).join('') : '<p class="empty">Produk tidak ditemukan.</p>'
}

function featuredCards() {
  return products.filter((product) => ['chatgpt', 'canva', 'notion'].includes(product.id)).map((product) => `
    <article class="featured-card">
      <div class="featured-art ${escapeHtml(product.color)}">${productArt(product)}</div>
      <div class="featured-info">
        <h3>${escapeHtml(product.name)}</h3>
        <p>${product.description}</p>
        <div class="card-bottom"><div><strong>${price(product)}</strong><small> / bulan</small></div>${cartToggle(product, true)}</div>
      </div>
    </article>`).join('')
}

function introCopy(title, accent, description) {
  const titleWords = title.split(' ')
  const words = [...titleWords, ...accent.split(' ')]
  const animatedTitle = words.map((word, index) => {
    const tag = index < titleWords.length ? 'span' : 'em'
    return `<${tag} class="intro-word" style="--word: ${index}">${escapeHtml(word)}</${tag}>`
  }).join(' ')

  const text = escapeHtml(description)
  return `<h2 aria-label="${escapeHtml(`${title} ${accent}`)}"><span aria-hidden="true">${animatedTitle}</span></h2>
    <p data-typing-delay="${540 + (words.length - 1) * 170}"><span class="intro-readable">${text}</span><span aria-hidden="true"><span class="intro-typed"></span><span class="intro-pending">${text}</span></span></p>`
}

function hero() {
  return `<section class="intro" id="toko" aria-labelledby="hero-title">
    <div class="hero">
      <div class="hero-aurora" aria-hidden="true"></div>
      <div class="intro-scenes">
        <div class="intro-scene is-current">
          <h1 class="hero-title" id="hero-title">
            <img class="hero-logo" src="${premifyLogo}" width="423" height="117" alt="Premify" fetchpriority="high">
          </h1>
        </div>
        <div class="intro-scene">
          ${introCopy('Welcome to', 'Premify.', 'Temukan langganan AI, desain, dan produktivitas untuk belajar, berkarya, dan menyelesaikan pekerjaan sehari-hari.')}
        </div>
        <div class="intro-scene">
          ${introCopy('Mau AI premium', 'lebih hemat?', 'Bandingkan pilihan langganan AI dan lihat harga bulanan di katalog Premify.')}
        </div>
        <div class="intro-scene">
          ${introCopy('Dari ide pertama', 'sampai siap dibagikan.', 'Tulis draf dengan AI, buat visual di Canva, lalu edit video di CapCut. Pilih tools yang kamu perlukan.')}
          <a class="button intro-shop" href="#katalog">Lihat katalog ${icon('arrowRight')}</a>
        </div>
      </div>
      <div class="intro-dots" role="group" aria-label="Bagian intro">
        ${['Logo Premify', 'Sambutan', 'AI premium', 'Pilihan tools'].map((label, step) => `
          <button class="intro-dot" type="button" data-intro-step="${step}"
            aria-label="Bagian ${step + 1} dari 4. ${label}" ${step === 0 ? 'aria-current="step"' : ''}></button>`).join('')}
      </div>
    </div>
  </section>`
}

function store() {
  return `
    <div class="store-links feature-strip">
      <a href="#kategori">${icon('grid')}<div><strong>Kategori langganan</strong><small>AI, desain, dan produktivitas</small></div></a>
      <a href="#katalog">${icon('tag')}<div><strong>Harga bulanan</strong><small>Lihat harga tiap produk</small></div></a>
      <a href="#pilihan">${icon('sparkles')}<div><strong>Pilihan AIpremium</strong><small>Produk dari tiap kategori</small></div></a>
      <a href="#status">${icon('clock')}<div><strong>Lacak pesanan</strong><small>Cek dengan kode pesanan</small></div></a>
    </div>
    <section class="categories section" id="kategori" aria-labelledby="categories-title">
      <div class="section-head"><h2 id="categories-title">Belanja per kategori</h2><a href="#katalog" data-category-link="Semua">Semua produk <span aria-hidden="true">↗</span></a></div>
      <div class="category-grid">${categoryCards()}</div>
    </section>
    <section class="section catalog" id="katalog" aria-labelledby="catalog-title">
      <div class="section-head carousel-toolbar"><h2 id="catalog-title">Katalog langganan</h2>
        <div class="carousel-controls">
          <button class="carousel-button icon-button" data-carousel-step="-1" aria-label="Produk sebelumnya" aria-controls="product-grid" disabled>${icon('chevronLeft')}</button>
          <button class="carousel-button icon-button" data-carousel-step="1" aria-label="Produk berikutnya" aria-controls="product-grid" disabled>${icon('chevronRight')}</button>
        </div>
      </div>
      <div class="filters">
        <div class="chips" aria-label="Kategori produk">${categoryChips()}</div>
        <div class="catalog-actions">
          <label class="search">${icon('search')}<input id="catalog-search" type="search" placeholder="Cari produk" aria-label="Cari produk" value="${escapeHtml(query)}"></label>
          <button class="button" id="open-wishlist" aria-haspopup="dialog">${icon('heart')} Favorit</button>
        </div>
      </div>
      <div class="product-carousel"><div class="grid" id="product-grid" aria-live="polite">${productCards()}</div></div>
    </section>
    <section class="section featured" id="pilihan" aria-labelledby="featured-title">
      <div class="section-head"><h2 id="featured-title">Pilihan AIpremium</h2></div>
      <div class="featured-grid" id="featured-grid">${featuredCards()}</div>
    </section>
    <div class="collection-grid">
      <a class="collection orange" href="#katalog" data-category-link="ai"><span>LANGGANAN AI</span><strong>Asisten untuk<br>ide dan riset.</strong><small>Lihat produk ↗</small><i aria-hidden="true">✦</i></a>
      <a class="collection charcoal" href="#katalog" data-category-link="desain"><span>LANGGANAN DESAIN</span><strong>Tools untuk<br>konten kreatif.</strong><small>Lihat produk ↗</small><i aria-hidden="true">✳</i></a>
    </div>
    <div class="trust-strip">
      <a href="#katalog">${icon('tag')}<div><strong>Harga dalam rupiah</strong><small>Biaya per bulan di katalog</small></div></a>
      <a href="#status">${icon('circleHelp')}<div><strong>Pantau pesanan</strong><small>Gunakan kode setelah checkout</small></div></a>
    </div>`
}

function orderDetails(order, status = orderStatuses[order.status]) {
  const names = order.items.map((item) => `${item.name} × ${item.quantity}`)
  return `<div class="order-result"><div><strong class="order-code">${escapeHtml(order.id)}</strong><p>${escapeHtml(names.join(', '))}</p>
    <p>Total QRIS ${rupiah.format(order.payable_amount)}</p></div><span class="tag status">${status}</span></div>`
}

function trackingOrderStatus(order) {
  if (order.status === 'pending') {
    if (order.proof_status === 'checking') return 'Bukti sedang dicocokkan'
    if (order.proof_status === 'matched' || order.proof_status === 'review') return 'Menunggu pemeriksaan admin'
  }
  return orderStatuses[order.status]
}

function trackingOrderDetails(order) {
  return orderDetails(order, trackingOrderStatus(order)) + paymentDetails(order)
}

function paymentNote(order) {
  return ['checking', 'review', 'matched'].includes(order.proof_status)
    ? 'Tunggu konfirmasi admin sebelum melakukan pembayaran lagi.'
    : 'Pindai QRIS, bayar sesuai nominal, lalu unggah bukti untuk diperiksa admin.'
}

function paymentDetails(order) {
  if (order.status !== 'pending') return ''
  const { subtotal, unique_code, payable_amount } = order
  let imageUrl
  try {
    imageUrl = qrisImage(qrisPayload(payable_amount))
  } catch {
    return '<p role="status">QR pembayaran tidak dapat ditampilkan.</p>'
  }
  return `<section class="payment-panel" aria-labelledby="payment-title">
    <div>
      <h2 id="payment-title">Pembayaran QRIS</h2>
      <p>Penerima QRIS <strong>Digital Store</strong></p>
      <dl class="payment-breakdown">
        <div><dt>Subtotal</dt><dd>${rupiah.format(subtotal)}</dd></div>
        <div><dt>Kode unik</dt><dd>+ ${rupiah.format(unique_code)}</dd></div>
        <div class="payment-total"><dt>Total pembayaran</dt><dd>${rupiah.format(payable_amount)}</dd></div>
      </dl>
      <p class="payment-note">${paymentNote(order)}</p>
      <p class="payment-monitor">Halaman ini memuat ulang status pesanan secara otomatis.</p>
    </div>
    <img class="payment-qr" src="${imageUrl}" width="240" height="240" alt="QRIS Digital Store untuk pembayaran ${rupiah.format(payable_amount)}">
  </section><div id="proof-result">${proofDetails(order)}</div>`
}

const proofMessages = {
  checking: 'AI sedang mencocokkan pembayaran Anda.',
  matched: 'Pembayaran cocok, menunggu konfirmasi admin.',
  review: 'Bukti diterima, menunggu pemeriksaan admin.',
  failed: 'Bukti belum tersimpan.',
}

const proofReviewMessages = {
  unreadable: 'Pemeriksaan otomatis belum dapat membaca rincian pada bukti.',
  amount: 'Nominal pada bukti belum dapat dicocokkan dengan total tagihan.',
  merchant: 'Nama toko pada bukti belum dapat dicocokkan dengan Digital Store.',
  reference: 'Nomor referensi transaksi belum terbaca pada bukti.',
  confirmation: 'Bukti belum menunjukkan bahwa transaksi berhasil.',
}

function proofDetails(order) {
  const status = order.proof_status
  const message = proofMessages[status]
  const reason = status === 'review' && Object.hasOwn(proofReviewMessages, order.proof_review_reason)
    ? proofReviewMessages[order.proof_review_reason]
    : ''
  const canUpload = status !== 'matched' && order.proof_can_retry !== false
  const help = status === 'review'
    ? 'Jika tersedia, Anda bisa mengunggah ulang bukti transaksi yang lengkap dan jelas.'
    : 'Unggah bukti transaksi dari aplikasi pembayaran untuk dicocokkan secara otomatis.'
  const limitMessage = status === 'failed'
    ? 'Batas unggahan tercapai. Hubungi admin dengan kode pesanan Anda.'
    : 'Batas unggahan tercapai. Tunggu hasil pemeriksaan bukti.'
  let checkoutToken = proofCheckoutTokens.get(order.id)
  if (!checkoutToken) {
    try { checkoutToken = sessionStorage.getItem(`premify-proof:${order.id}`) } catch { /* Email can verify the order instead. */ }
  }
  return `<section class="payment-proof" aria-labelledby="payment-proof-title">
    <h2 id="payment-proof-title">Bukti pembayaran</h2>
    ${message ? `<div class="proof-notice" data-state="${status}" role="status">
      ${icon(status === 'matched' ? 'check' : status === 'checking' ? 'clock' : 'circleHelp')}
      <div><p class="proof-status" data-state="${status}">${message}</p>
      ${reason ? `<p class="proof-reason">${reason}</p>` : ''}</div>
    </div>` : ''}
    ${canUpload ? `<form id="proof-form">
      <p class="proof-help">${help}</p>
      <input type="hidden" name="id" value="${escapeHtml(order.id)}">
      ${checkoutToken ? `<input type="hidden" name="checkout_token" value="${escapeHtml(checkoutToken)}">` : `
        <label for="proof-email">Verifikasi email pesanan</label>
        <input id="proof-email" type="email" name="email" autocomplete="email" maxlength="254" required>`}
      <label for="proof-file">Gambar bukti <small>JPG, PNG, atau WebP · maks. 4 MB</small></label>
      <input id="proof-file" type="file" name="proof" accept="image/jpeg,image/png,image/webp" required>
      <button class="button lookup-submit">${status === 'review' || status === 'failed' ? 'Unggah ulang bukti' : 'Unggah bukti'}</button>
      <p id="proof-feedback" role="status"></p>
    </form>` : status === 'matched' ? '' : `<p class="proof-limit">${limitMessage}</p>`}
  </section>`
}

function updateTrackingStatus(result, order) {
  result.querySelector('.order-result .status').textContent = trackingOrderStatus(order)
  const note = result.querySelector('.payment-note')
  if (note) note.textContent = paymentNote(order)
}

function updateTrackingProof(result, order) {
  updateTrackingStatus(result, order)
  const proof = result.querySelector('#proof-result')
  if (proof) proof.innerHTML = proofDetails(order)
}

async function submitPaymentProof(form) {
  const submit = form.querySelector('button')
  if (submit.disabled) return
  const payload = new FormData(form)
  const feedback = form.querySelector('#proof-feedback')
  if (payload.get('proof').size > 4 * 1024 * 1024) {
    feedback.textContent = 'Ukuran gambar maksimal 4 MB.'
    return
  }
  const version = ++trackingVersion
  clearTimeout(trackingTimer)
  const result = document.querySelector('#tracking-result')
  const previousNotice = form.closest('.payment-proof').querySelector('.proof-notice')
  submit.disabled = true
  if (previousNotice) previousNotice.hidden = true
  updateTrackingStatus(result, { ...trackedOrder, proof_status: 'checking' })
  feedback.textContent = proofMessages.checking
  try {
    const order = await uploadPaymentProof(payload)
    if (version !== trackingVersion || !form.isConnected) return
    trackedOrder = order
    if (order.status === 'pending') updateTrackingProof(result, order)
    else result.innerHTML = trackingOrderDetails(order)
  } catch (error) {
    if (version !== trackingVersion || !form.isConnected) return
    if (previousNotice) previousNotice.hidden = false
    updateTrackingStatus(result, trackedOrder)
    feedback.textContent = error.message
  } finally {
    submit.disabled = false
    if (version === trackingVersion) scheduleTrackingCheck(tracking)
  }
}

function lookupPage({ title, description, formId, fieldId, label, input, button, feedbackId, feedback = '', resultId, result = '' }) {
  return `<section class="lookup-page" aria-labelledby="${formId}-title">
    <h1 id="${formId}-title">${title}</h1>
    <p id="${formId}-help" class="lookup-help">${description}</p>
    <form id="${formId}" autocomplete="off">
      <label for="${fieldId}">${label}</label>
      <div class="form-row">
        <input id="${fieldId}" aria-describedby="${formId}-help ${feedbackId}" ${input} required>
        <button class="button lookup-submit">${button}</button>
      </div>
    </form>
    <p id="${feedbackId}" class="lookup-feedback" role="status">${escapeHtml(feedback)}</p>
    <div id="${resultId}">${result}</div>
  </section>`
}

function trackPage() {
  return lookupPage({
    title: 'Status Pembelian',
    description: 'Masukkan kode pesanan untuk melihat status pembayaran dan tagihan QRIS.',
    formId: 'track-form', fieldId: 'code', label: 'Kode pesanan',
    input: `name="code" value="${escapeHtml(tracking)}" maxlength="36" placeholder="Masukkan kode pesanan" spellcheck="false" autocapitalize="off"`,
    button: 'Cek status', feedbackId: 'tracking-feedback', feedback: trackingError,
    resultId: 'tracking-result', result: trackedOrder ? trackingOrderDetails(trackedOrder) : '',
  })
}

function scheduleTrackingCheck(code) {
  clearTimeout(trackingTimer)
  if (location.hash !== '#status' || trackedOrder?.id !== code || trackedOrder.status !== 'pending') return
  trackingTimer = setTimeout(() => {
    if (document.hidden) scheduleTrackingCheck(code)
    else trackOrder(code, true)
  }, trackingInterval)
}

async function trackOrder(code, automatic = false) {
  clearTimeout(trackingTimer)
  const version = ++trackingVersion
  const feedback = document.querySelector('#tracking-feedback')
  const result = document.querySelector('#tracking-result')
  tracking = code
  if (!automatic) {
    trackingError = ''
    if (trackedOrder?.id !== code) {
      trackedOrder = null
      result.innerHTML = ''
    }
    feedback.textContent = 'Memeriksa pesanan…'
  }
  try {
    const order = await orderRequest('track', { id: code })
    if (version !== trackingVersion || !result.isConnected) return
    const previousOrder = trackedOrder
    const previousStatus = previousOrder?.status
    trackedOrder = order
    trackingError = ''
    if (!automatic || previousStatus !== order.status) {
      result.innerHTML = trackingOrderDetails(order)
    } else if (order.status === 'pending' && (
      previousOrder.proof_status !== order.proof_status ||
      previousOrder.proof_review_reason !== order.proof_review_reason ||
      previousOrder.proof_can_retry !== order.proof_can_retry
    )) {
      updateTrackingProof(result, order)
    }
    feedback.textContent = previousStatus === 'pending' && order.status === 'paid' ? 'Pembayaran dikonfirmasi.' : ''
    try { sessionStorage.setItem('premify-order-code', code) } catch { /* Optional on refresh. */ }
  } catch (error) {
    if (version !== trackingVersion || !result.isConnected) return
    if (error.status === 400 || error.status === 404) {
      trackedOrder = null
      result.innerHTML = ''
    }
    trackingError = automatic && trackedOrder ? 'Pemeriksaan tertunda. Status akan diperiksa kembali.' : error.message
    if (feedback.textContent !== trackingError) feedback.textContent = trackingError
  }
  scheduleTrackingCheck(code)
}

function apiKeyPage() {
  return lookupPage({
    title: 'Cek API Key',
    description: 'Masukkan API key untuk melihat sisa token.',
    formId: 'api-key-form', fieldId: 'api-key', label: 'API Key',
    input: 'type="password" maxlength="256" placeholder="sk-••••••••" spellcheck="false" autocapitalize="off"',
    button: 'Cek kuota', feedbackId: 'api-key-feedback', resultId: 'api-usage-result',
  })
}

function usageDetails({ package: packageName, tokens }) {
  const row = (label, value) => value === undefined ? '' : `<div><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>`
  const tokenLabel = (value) => value?.match(/^(\d{1,3}(?:,\d{3})+|\d+)(?:\s+\([^)]*\))?$/)?.[1] ?? value
  const remaining = tokenLabel(tokens.remaining)
  const total = tokenLabel(tokens.total)
  const used = tokenLabel(tokens.used)
  const count = (value) => /^\d[\d,]*$/.test(value ?? '') ? Number(value.replaceAll(',', '')) : NaN
  const capacity = count(total)
  const usedCount = count(used)
  const ratio = capacity > 0 && usedCount >= 0 && usedCount <= capacity ? usedCount / capacity * 100 : null
  const percent = ratio === null ? tokens.used_percent : `${ratio > 99.99 && ratio < 100 ? '>99.99' : Number(ratio.toFixed(2))}%`

  return `<section class="usage-panel" aria-labelledby="usage-title">
    <div class="usage-tokens">
      <div class="usage-package">
        <span class="usage-package-icon">${icon('sparkles')}</span>
        <h2 id="usage-title">${packageName ? escapeHtml(packageName) : 'Penggunaan API'}</h2>
      </div>
      <dl class="usage-remaining"><dt>Sisa token</dt><dd>${escapeHtml(remaining)}</dd></dl>
      ${ratio !== null ? `<progress class="usage-progress" aria-label="Proporsi token terpakai" max="100" value="${ratio}"></progress>` : ''}
      <dl class="usage-grid usage-token-details">
        ${row('Total token', total)}
        ${row('Token terpakai', used)}
        ${row('Persentase terpakai', percent)}
      </dl>
    </div>
  </section>`
}

async function checkApiKey(form) {
  const input = form.querySelector('#api-key')
  const submit = form.querySelector('button')
  const feedback = document.querySelector('#api-key-feedback')
  const result = document.querySelector('#api-usage-result')
  if (submit.disabled) return

  const key = input.value.trim()
  result.innerHTML = ''
  delete feedback.dataset.state
  if (!/^sk-[A-Za-z0-9_-]{1,253}$/.test(key)) {
    input.setAttribute('aria-invalid', 'true')
    feedback.dataset.state = 'error'
    feedback.textContent = 'Masukkan API key berawalan sk-.'
    input.focus()
    return
  }

  submit.disabled = true
  submit.textContent = 'Memeriksa…'
  input.readOnly = true
  input.value = ''
  feedback.textContent = 'Memeriksa penggunaan API…'
  try {
    const usage = await apiKeyUsage(key)
    result.innerHTML = usageDetails(usage)
    feedback.textContent = `Sisa token ${usage.tokens.remaining}.`
    feedback.dataset.state = 'announced'
  } catch (error) {
    feedback.dataset.state = 'error'
    feedback.textContent = error.message
    if (error.status === 401) input.setAttribute('aria-invalid', 'true')
  } finally {
    submit.disabled = false
    submit.textContent = 'Cek kuota'
    input.readOnly = false
  }
}

function adminPage() {
  const feedback = '<p id="admin-feedback" role="status"></p>'
  const logo = `<img src="${premifyLogo}" width="423" height="117" alt="Premify">`
  const storeLink = `<a class="admin-store-link" href="#toko">${icon('externalLink')}<span>Kembali ke toko</span></a>`
  if (!adminToken) {
    return `<main class="admin-auth">
      <div class="admin-auth-brand">${logo}${storeLink}</div>
      <div class="admin-auth-body">
      <section class="admin-signin" aria-labelledby="admin-title">
      <h1 id="admin-title">Masuk Admin</h1>
      <p>${adminChallenge ? 'Masukkan kode 6 digit dari aplikasi authenticator.' : 'Masukkan kata sandi untuk melanjutkan ke verifikasi authenticator.'}</p>
      <form id="admin-login" class="admin-confirm">
        ${adminChallenge ? `
          ${adminChallenge.uri ? `<img class="admin-mfa-qr" src="${qrisImage(adminChallenge.uri)}" alt="Pindai kode QR di aplikasi authenticator" width="180" height="180">` : ''}
          <label>Kode authenticator<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label>
          <button type="submit" class="button admin-primary">Verifikasi dan masuk</button>
          <button type="button" id="admin-mfa-back" class="admin-secondary">Kembali</button>
        ` : `
          <label>Kata sandi<input name="password" type="password" autocomplete="current-password" required></label>
          <details><summary>Siapkan authenticator pertama kali</summary>
            <label>Kode setup<input name="setupCode" type="password" autocomplete="off" maxlength="128"></label>
          </details>
          <button type="submit" class="button admin-primary">Lanjut</button>
        `}
      </form>
      ${feedback}
    </section></div></main>`
  }

  const sections = [['orders', 'Pesanan', 'receiptText'], ['products', 'Produk', 'package'], ['categories', 'Kategori', 'grid']]
  return `<div class="admin admin-layout">
    <aside class="admin-sidebar">
      <div class="admin-brand">${logo}</div>
      <nav class="admin-tabs" aria-label="Menu admin">${sections.map(([id, title, glyph]) =>
        `<button type="button" data-admin-section="${id}" aria-pressed="${adminSection === id}">${icon(glyph)}<span>${title}</span></button>`).join('')}</nav>
      <div class="admin-sidebar-actions">
        ${storeLink}
        <button type="button" id="admin-logout">${icon('logOut')}<span>Keluar</span></button>
      </div>
    </aside>
    <div class="admin-stage">
      <header class="admin-toolbar">
        <h1 id="admin-title">Panel Admin</h1>
        ${icon('chevronRight')}<span>${sections.find(([id]) => id === adminSection)[1]}</span>
      </header>
      <main class="admin-workspace">
        ${feedback}
        ${adminSection === 'orders' ? adminPayments() : adminCatalogPage(adminSection, adminCatalog, catalogEditing, escapeHtml, price)}
      </main>
    </div>
  </div>`
}

function adminPaymentConfirmation(order) {
  const amount = order.proof_details?.amount
  const reference = order.proof_details?.reference
  const detectedAmount = Number.isSafeInteger(amount) && amount > 0 ? amount : ''
  const detectedReference = typeof reference === 'string' && /^[A-Z0-9./_-]{3,100}$/.test(reference) ? reference : ''

  return `<form class="admin-confirm" data-confirm-order="${escapeHtml(order.id)}">
    <label>Nominal masuk (Rp)
      <input type="number" name="amount" min="1" step="1" value="${detectedAmount}" required>
      <small>${detectedAmount ? 'Terbaca dari bukti. Cocokkan dengan nominal masuk.' : 'Isi nominal dari transaksi masuk.'}</small>
    </label>
    <label>Referensi transaksi
      <input name="reference" maxlength="100" autocomplete="off" value="${escapeHtml(detectedReference)}" required>
      <small>${detectedReference ? 'Terbaca dari bukti. Cocokkan dengan referensi transaksi.' : 'Isi referensi dari detail transaksi GoPay Merchant.'}</small>
    </label>
    <button class="button admin-primary">Konfirmasi dibayar</button>
  </form>`
}

function adminPayments() {
  return `<section class="admin-payments" aria-labelledby="admin-payments-title">
      <div class="admin-heading admin-orders-heading">
        <div>
          <h2 id="admin-payments-title">Pesanan dan Pembayaran</h2>
          <p>Cocokkan nominal dan referensi transaksi dengan GoPay Merchant.</p>
        </div>
        <button id="admin-refresh" type="button" class="admin-secondary">${icon('refreshCw')} Muat ulang</button>
      </div>
      <div class="admin-list">${adminOrders.map((order) => `<article class="admin-order" data-order-status="${escapeHtml(order.status)}">
      ${orderDetails(order)}
      <dl class="order-contact">
        <div><dt>Email</dt><dd>${escapeHtml(order.email)}</dd></div>
        <div><dt>WhatsApp</dt><dd>${escapeHtml(order.whatsapp)}</dd></div>
      </dl>
      ${order.proof_status && order.proof_status !== 'none' ? `<div class="admin-proof">
        <p>${proofMessages[order.proof_status] || ''}</p>
        ${order.proof_details ? `<p>Nominal pada bukti ${order.proof_details.amount ? rupiah.format(order.proof_details.amount) : 'tidak terbaca'} · Toko ${escapeHtml(order.proof_details.merchant || 'tidak terbaca')} · Referensi ${escapeHtml(order.proof_details.reference || 'tidak terbaca')}</p>` : ''}
        <button type="button" class="text-button" data-view-proof="${escapeHtml(order.id)}">Siapkan tautan bukti</button>
        <span class="admin-proof-link" role="status"></span>
      </div>` : ''}
      ${order.status === 'pending' ? adminPaymentConfirmation(order) : order.payment_reference ? `<p>Referensi transaksi ${escapeHtml(order.payment_reference)}</p>` : ''}
    </article>`).join('') || `<div class="admin-orders-empty">${icon('receiptText')}<p>${adminOrdersLoaded ? 'Belum ada pesanan.' : 'Daftar pesanan belum dimuat.'}</p></div>`}</div>
    <div class="admin-pagination">
      <button id="admin-prev" type="button" class="admin-secondary" ${adminOffset === 0 ? 'disabled' : ''}>${icon('chevronLeft')} Sebelumnya</button>
      <button id="admin-next" type="button" class="admin-secondary" ${adminHasMore ? '' : 'disabled'}>Berikutnya ${icon('chevronRight')}</button>
    </div>
    </section>`
}

async function loadAdminOrders(offset = adminOffset, message = '') {
  const token = adminToken
  showAdminFeedback('Memuat pesanan…')
  const data = await orderRequest('list', { offset }, token)
  if (token !== adminToken) return
  adminOrders = data.orders
  adminOrdersLoaded = true
  adminHasMore = data.hasMore
  adminOffset = offset
  if (location.hash === adminRoute && adminSection === 'orders') {
    app.querySelector('.admin-payments').outerHTML = adminPayments()
    showAdminFeedback(message, 'success')
  }
}

function showAdminFeedback(message, tone = 'info') {
  const feedback = document.querySelector('#admin-feedback')
  if (feedback) {
    feedback.dataset.tone = tone
    feedback.textContent = message
  }
}

async function loadAdminCatalog() {
  const token = adminToken
  const version = ++adminCatalogVersion
  showAdminFeedback('Memuat katalog…')
  try {
    const data = await orderRequest('catalog-admin', {}, token)
    if (token !== adminToken || version !== adminCatalogVersion) return
    adminCatalog = data
    if (location.hash === adminRoute && adminSection !== 'orders') {
      app.querySelector('.admin-catalog').outerHTML = adminCatalogPage(adminSection, adminCatalog, catalogEditing, escapeHtml, price)
      showAdminFeedback('')
    }
  } catch (error) {
    if (token === adminToken && version === adminCatalogVersion) adminError(error)
  }
}

async function saveCatalog(action, details, message, image) {
  if (catalogSaving) return
  const token = adminToken
  catalogSaving = true
  app.querySelector('.admin').inert = true
  showAdminFeedback('Menyimpan perubahan…')
  try {
    const item = image
      ? await saveProductWithImage(details, image, token)
      : await orderRequest(action, details, token)
    catalogState = 'idle'
    if (adminToken !== token) return
    adminCatalogVersion++
    const key = action === 'save-category' ? 'categories' : 'products'
    const entries = adminCatalog[key].filter((entry) => entry.id !== item.id)
    adminCatalog[key] = [...entries, item].sort((a, b) => a.name.localeCompare(b.name, 'id'))
    if (action !== 'set-product-active') catalogEditing = undefined
    if (location.hash === adminRoute) {
      render()
      showAdminFeedback(message, 'success')
      app.querySelector(`[data-catalog-edit="${item.id}"]`)?.focus({ preventScroll: true })
    } else {
      loadCatalog().catch(() => {})
    }
  } catch (error) {
    if (adminToken === token) adminError(error)
  } finally {
    catalogSaving = false
    const panel = app.querySelector('.admin')
    if (panel) panel.inert = false
  }
}

function updateCatalogImagePreview(form) {
  const draft = catalogImageDrafts.get(form)
  const preview = form.querySelector('[data-product-preview]')
  const src = form.elements.removeImage?.checked ? '' : (draft?.preview || preview.dataset.currentPhoto)
  preview.hidden = !src
  if (src) preview.src = src
  else preview.removeAttribute('src')
}

async function prepareCatalogImage(input) {
  const form = input.form
  const submit = form.querySelector('[type="submit"]')
  const status = form.querySelector('.catalog-image-status')
  const file = input.files[0]
  const draft = {}
  catalogImageDrafts.set(form, draft)
  if (file && form.elements.removeImage) form.elements.removeImage.checked = false
  updateCatalogImagePreview(form)
  submit.disabled = Boolean(file)
  input.setCustomValidity('')
  status.textContent = file ? 'Mengompres gambar…' : ''
  if (!file) return

  try {
    const { compressProductImage } = await import('./product-image.js')
    const image = await compressProductImage(file)
    const preview = await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.onerror = () => reject(new Error('Pratinjau foto tidak dapat dibuat.'))
      reader.readAsDataURL(image)
    })
    if (catalogImageDrafts.get(form) !== draft || !form.isConnected) return
    Object.assign(draft, { image, preview })
    updateCatalogImagePreview(form)
    status.textContent = `WebP siap · ${Math.ceil(file.size / 1024)} KB → ${Math.ceil(image.size / 1024)} KB`
  } catch (error) {
    if (catalogImageDrafts.get(form) !== draft || !form.isConnected) return
    input.setCustomValidity(error.message)
    status.textContent = error.message
  } finally {
    if (catalogImageDrafts.get(form) === draft) submit.disabled = false
  }
}

function adminError(error) {
  if (error.status === 401 || error.status === 403) {
    clearAdminSession()
    if (location.hash === adminRoute) render()
  }
  showAdminFeedback(error.message, 'error')
}

function clearAdminSession() {
  adminToken = undefined
  adminChallenge = undefined
  adminOrders = []
  adminOrdersLoaded = false
  adminOffset = 0
  adminHasMore = false
  adminSection = 'orders'
  adminCatalog = undefined
  catalogEditing = undefined
}

async function prepareProofLink(button) {
  const feedback = button.nextElementSibling
  button.disabled = true
  feedback.textContent = 'Memuat bukti…'
  try {
    const url = await paymentProofUrl(button.dataset.viewProof, adminToken)
    const link = document.createElement('a')
    link.href = url
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    link.textContent = 'Buka gambar bukti'
    feedback.replaceChildren(link)
  } catch (error) {
    feedback.textContent = error.message
  } finally {
    button.disabled = false
  }
}

function cartItemCount() {
  return [...cart.values()].reduce((sum, quantity) => sum + quantity, 0)
}

function cartMonthlyTotal() {
  return products.reduce((sum, product) => sum + product.price * (cart.get(product.id) || 0), 0)
}

function updateCartButton() {
  const count = cartItemCount()
  document.querySelector('#cart-count').textContent = count
  document.querySelector('#open-cart').setAttribute('aria-label', `Keranjang, ${count} item`)
  const summaryCount = document.querySelector('#cart-summary-count')
  if (summaryCount) {
    summaryCount.textContent = `${count} item`
    document.querySelector('#cart-monthly-total').textContent = rupiah.format(cartMonthlyTotal())
  }
}

function refreshCart() {
  const selected = products.filter((product) => cart.has(product.id))
  const body = document.querySelector('#cart-body')
  if (catalogState !== 'ready') {
    body.innerHTML = catalogState === 'error'
      ? '<p role="status">Keranjang belum bisa dimuat. <button type="button" class="text-button" data-catalog-retry>Muat ulang</button></p>'
      : '<p role="status">Memuat keranjang…</p>'
    return
  }
  body.innerHTML = selected.length ? `
    <form id="checkout-form">
      <div class="cart-scroll">
      <section class="cart-summary" aria-labelledby="cart-summary-title">
        <h3 id="cart-summary-title">Ringkasan pesanan <span id="cart-summary-count">${cartItemCount()} item</span></h3>
        <ul class="cart-list">${selected.map((product) => `<li data-cart-product="${escapeHtml(product.id)}">
          ${badge(product)}<div class="cart-product"><strong>${escapeHtml(product.name)}</strong><small>${price(product)} / bulan</small></div>
          <div class="cart-quantity" role="group" aria-label="Jumlah ${escapeHtml(product.name)}">
            <button type="button" data-quantity-step="-1" aria-label="Kurangi jumlah ${escapeHtml(product.name)}" ${cart.get(product.id) === 1 ? 'disabled' : ''}>−</button>
            <output aria-live="polite">${cart.get(product.id)}</output>
            <button type="button" data-quantity-step="1" ${cart.get(product.id) === maxQuantity ? 'disabled' : ''} aria-label="Tambah jumlah ${escapeHtml(product.name)}">+</button>
          </div>
          <button type="button" class="icon-button cart-remove" data-remove="${escapeHtml(product.id)}" aria-label="Hapus ${escapeHtml(product.name)}">${icon('x')}</button>
        </li>`).join('')}</ul>
      </section>
      <fieldset class="checkout-contact" id="checkout-contact">
        <legend>Kontak pembeli</legend>
        <label for="checkout-email">Email <span aria-hidden="true">*</span></label>
        <input id="checkout-email" type="email" autocomplete="email" maxlength="254" pattern="[^@]+@[^@]+[.][^@]+" placeholder="nama@contoh.com" aria-describedby="checkout-email-help" required>
        <label for="checkout-whatsapp">Nomor WhatsApp <span aria-hidden="true">*</span></label>
        <input id="checkout-whatsapp" type="tel" autocomplete="tel" maxlength="32" placeholder="0812 3456 7890" aria-describedby="checkout-whatsapp-help" required>
        <div class="checkout-contact-note">
          ${icon('circleHelp')}
          <div>
            <small><strong>Email dan nomor WhatsApp wajib dicantumkan.</strong></small>
            <small id="checkout-email-help">Kredensial akun akan dikirim ke <strong>alamat email</strong> yang Anda cantumkan.</small>
            <small id="checkout-whatsapp-help">Jika ada kendala pada pesanan, tim kami akan menghubungi Anda melalui <strong>WhatsApp</strong>.</small>
          </div>
        </div>
      </fieldset>
      <section class="checkout-review" id="checkout-review" aria-labelledby="checkout-review-title" hidden>
        <h3 id="checkout-review-title" tabindex="-1">Periksa kontakmu</h3>
        <p>Kredensial akan dikirim ke email di bawah. Pastikan email dan WhatsApp sudah benar sebelum membuat pesanan.</p>
        <dl class="order-contact">
          <div><dt>Email</dt><dd id="checkout-review-email"></dd></div>
          <div><dt>WhatsApp</dt><dd id="checkout-review-whatsapp"></dd></div>
        </dl>
        <button class="text-button" id="checkout-edit" type="button">Ubah kontak</button>
      </section>
      </div>
      <div class="cart-footer">
        <div class="total"><span>Total <small>/ bulan</small></span><strong id="cart-monthly-total">${rupiah.format(cartMonthlyTotal())}</strong></div>
        <button class="button cart-checkout" id="checkout"><span id="checkout-label">Periksa kontak</span>${icon('arrowRight')}</button>
        <p id="cart-feedback" role="status"></p>
      </div>
    </form>` : `<div class="cart-empty">${icon('shoppingCart')}<p>Keranjangmu masih kosong.</p><a class="button cart-checkout" href="#katalog">Lihat katalog ${icon('arrowRight')}</a></div>`
  if (cartCatalogNotice) {
    const notice = document.createElement('p')
    notice.className = 'cart-catalog-notice'
    notice.setAttribute('role', 'status')
    notice.textContent = cartCatalogNotice
    body.prepend(notice)
    cartCatalogNotice = ''
  }
}

function checkoutContact() {
  const email = document.querySelector('#checkout-email').value.trim()
  const input = document.querySelector('#checkout-whatsapp')
  const digits = input.value.trim().replace(/[\s()-]/g, '')
  const whatsapp = digits.startsWith('0') ? `+62${digits.slice(1)}` : digits.startsWith('62') ? `+${digits}` : digits
  const valid = whatsapp.startsWith('+62') ? /^\+628\d{7,11}$/.test(whatsapp) : /^\+[1-9]\d{7,14}$/.test(whatsapp)
  input.setCustomValidity(valid ? '' : 'Masukkan nomor WhatsApp yang benar, misalnya 0812 3456 7890 atau +6281234567890.')
  return input.reportValidity() ? { email, whatsapp } : null
}

function showCheckoutReview(contact) {
  const reviewing = Boolean(contact)
  document.querySelector('#checkout-contact').hidden = reviewing
  document.querySelector('#checkout-review').hidden = !reviewing
  document.querySelector('#checkout-label').textContent = reviewing ? 'Buat pesanan & QRIS' : 'Periksa kontak'
  document.querySelector('#cart-feedback').textContent = ''
  if (reviewing) {
    document.querySelector('#checkout-review-email').textContent = contact.email
    document.querySelector('#checkout-review-whatsapp').textContent = contact.whatsapp
    document.querySelector('#checkout-review-title').focus()
  } else document.querySelector('#checkout-email').focus()
}

function navigationLinks() {
  return `<a href="#toko">Beranda</a><a href="#katalog">Katalog</a>
    <a href="#status">Status Pembelian</a>
    <a href="#cek-api-key">Cek API Key</a>`
}

function dialog(id, title, body, className = '') {
  return `<dialog class="${className}" id="${id}-dialog" aria-labelledby="${id}-title"><div class="dialog-head">
    <h2 id="${id}-title">${title}</h2><form method="dialog"><button class="icon-button" aria-label="Tutup ${title.toLowerCase()}">${icon('x')}</button></form>
    </div>${body}</dialog>`
}

function render() {
  cancelAnimationFrame(introTypingFrame)
  const route = location.hash
  if (route === adminRoute) {
    app.innerHTML = adminPage()
    return
  }
  const standalonePages = { '#status': trackPage, '#cek-api-key': apiKeyPage }
  const isStore = !standalonePages[route]
  const page = (standalonePages[route] || store)()
  app.innerHTML = `<header class="header ${isStore ? 'header-store' : 'is-compact'}"><div class="shell header-inner">
    <button class="mobile-menu-button icon-button" id="open-menu" aria-label="Buka menu" aria-haspopup="dialog">${icon('menu')}</button>
    <a class="brand nav-brand" href="#toko"><img src="${premifyLogo}" width="423" height="117" alt="Premify"></a>
    <nav aria-label="Menu utama">${navigationLinks()}</nav>
    <div class="header-actions">
      <button class="icon-button cart-button" id="open-cart" aria-label="Keranjang, ${cartItemCount()} item" aria-haspopup="dialog">${icon('shoppingCart')}<span id="cart-count">${cartItemCount()}</span></button>
    </div>
  </div></header>
  <main>${isStore ? hero() : ''}<div class="shell">${page}</div></main>
  <footer class="site-footer"><div class="shell footer">
    <div class="footer-links">
      <div><a class="brand" href="#toko"><img src="${premifyLogo}" width="423" height="117" alt="Premify"></a><p>Langganan AI, desain, dan produktivitas.</p></div>
      <div><strong>Jelajahi</strong><a href="#katalog">Katalog</a><a href="#kategori">Kategori</a><a href="#pilihan">Pilihan produk</a></div>
      <div><strong>Pesanan</strong><a href="#status">Cek status</a></div>
    </div>
    <div class="footer-bottom"><span>© ${new Date().getFullYear()} Premify</span><span>Toko digital</span></div>
  </div></footer>
  ${dialog('menu', 'Menu', `<nav class="menu-list" aria-label="Menu mobile">${navigationLinks()}</nav>`, 'drawer')}
  ${dialog('wishlist', 'Favorit', '<div id="wishlist-body"></div><div class="toast" role="status"></div>', 'drawer')}
  ${dialog('cart', 'Keranjang', '<div id="cart-body"></div>', 'drawer')}
  <div class="toast" role="status"></div>`
  const banner = app.querySelector('.hero')
  if (banner) bindAurora(banner)
}

function bindAurora(banner) {
  const canHover = matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)')
  banner.addEventListener('pointermove', (event) => {
    if (!canHover.matches || event.pointerType === 'touch') return
    const bounds = banner.getBoundingClientRect()
    const x = event.clientX - bounds.left
    const y = event.clientY - bounds.top
    banner.setAttribute('data-aurora-active', '')
    banner.style.setProperty('--glow-x', `${x}px`)
    banner.style.setProperty('--glow-y', `${y}px`)
    banner.style.setProperty('--aurora-x', `${(x / bounds.width - 0.5) * 30}%`)
    banner.style.setProperty('--aurora-y', `${(y / bounds.height - 0.5) * 34}%`)
  })
  banner.addEventListener('pointerleave', () => {
    banner.removeAttribute('data-aurora-active')
    banner.style.removeProperty('--aurora-x')
    banner.style.removeProperty('--aurora-y')
  })
}

function applyCategory(value) {
  category = value
  document.querySelectorAll('[data-category]').forEach((chip) => {
    chip.setAttribute('aria-pressed', chip.dataset.category === category)
  })
  refreshProducts()
}

function updateCarousel() {
  const grid = document.querySelector('#product-grid')
  if (!grid) return
  document.querySelector('[data-carousel-step="-1"]').disabled = grid.scrollLeft <= 1
  document.querySelector('[data-carousel-step="1"]').disabled = grid.scrollLeft + grid.clientWidth >= grid.scrollWidth - 1
}

function refreshProducts() {
  const grid = document.querySelector('#product-grid')
  if (!grid) return
  grid.innerHTML = productCards()
  grid.scrollLeft = 0
  updateCarousel()
}

function syncProductButtons(product) {
  const { id } = product
  document.querySelectorAll(`[data-add="${id}"]`).forEach((button) => {
    const selected = cart.has(id)
    const quick = button.hasAttribute('data-quick')
    button.innerHTML = cartButtonContent(selected, quick)
    button.setAttribute('aria-pressed', selected)
    button.setAttribute('aria-label', cartLabel(product, selected, quick))
  })
  document.querySelectorAll(`[data-wishlist="${id}"]`).forEach((button) => {
    button.setAttribute('aria-pressed', wishlist.has(id))
    button.setAttribute('aria-label', wishlistLabel(product, wishlist.has(id)))
  })
}

function showToast(message) {
  clearTimeout(toastTimer)
  document.querySelectorAll('.toast').forEach((element) => { element.textContent = '' })
  const toast = document.querySelector('dialog[open] .toast') || app.querySelector(':scope > .toast')
  toast.textContent = message
  toastTimer = setTimeout(() => { toast.textContent = '' }, 2600)
}

function refreshWishlist() {
  const selected = products.filter((product) => wishlist.has(product.id))
  document.querySelector('#wishlist-body').innerHTML = selected.length ? `
    <ul class="cart-list">${selected.map((product) => `<li>
      <div><strong>${escapeHtml(product.name)}</strong><small>${price(product)} / bulan</small></div>
      <div class="header-actions">${cartToggle(product)}${wishlistToggle(product)}</div></li>`).join('')}</ul>` : '<p>Belum ada produk favorit.</p>'
}

function filterCatalog(nextCategory) {
  query = ''
  const input = document.querySelector('#catalog-search')
  if (input) input.value = query
  applyCategory(nextCategory)
  if (location.hash === '#katalog') document.querySelector('#katalog').scrollIntoView()
  else location.hash = 'katalog'
}

function openDialog(id) {
  if (id === 'cart-dialog') refreshCart()
  if (id === 'wishlist-dialog') refreshWishlist()
  document.getElementById(id).showModal()
}

app.addEventListener('click', (event) => {
  const target = event.target

  const link = target.closest('a[href^="#"]')
  if (link) {
    link.closest('dialog')?.close()
    if (link.dataset.categoryLink) {
      event.preventDefault()
      filterCatalog(link.dataset.categoryLink)
    }
    return
  }

  const button = target.closest('button')
  if (!button) return
  if (button.hasAttribute('data-catalog-retry')) {
    loadCatalog().catch(() => {})
    return
  }
  if (button.dataset.adminSection) {
    if (adminSection === button.dataset.adminSection) return
    adminSection = button.dataset.adminSection
    catalogEditing = undefined
    render()
    app.querySelector(`[data-admin-section="${adminSection}"]`).focus()
    if (adminSection === 'orders') loadAdminOrders().catch(adminError)
    else if (!adminCatalog) loadAdminCatalog()
    return
  }
  if (button.id === 'admin-catalog-refresh') {
    loadAdminCatalog()
    return
  }
  if (button.id === 'admin-catalog-add' || button.dataset.catalogEdit) {
    catalogEditing = { id: button.dataset.catalogEdit || crypto.randomUUID(), creating: !button.dataset.catalogEdit }
    render()
    const editor = app.querySelector('#admin-catalog-form')
    editor.elements.name.focus({ preventScroll: true })
    editor.scrollIntoView({ block: 'nearest' })
    return
  }
  if (button.id === 'admin-catalog-cancel') {
    catalogEditing = undefined
    render()
    app.querySelector('#admin-catalog-add').focus()
    return
  }
  if (button.dataset.catalogToggle) {
    const active = button.dataset.active === 'true'
    saveCatalog('set-product-active', { id: button.dataset.catalogToggle, active },
      active ? 'Produk diaktifkan.' : 'Produk dinonaktifkan.')
    return
  }
  if (button.dataset.viewProof) {
    prepareProofLink(button)
    return
  }
  if (button.dataset.introStep !== undefined) {
    goToIntroStep(Number(button.dataset.introStep))
    return
  }
  if (dialogIds[button.id]) openDialog(dialogIds[button.id])
  if (button.dataset.category) applyCategory(button.dataset.category)
  if (button.dataset.carouselStep) {
    const grid = document.querySelector('#product-grid')
    const cardWidth = grid.querySelector('.card').getBoundingClientRect().width
    const gap = parseFloat(getComputedStyle(grid).columnGap) || 0
    grid.scrollBy({ left: Number(button.dataset.carouselStep) * (cardWidth + gap) })
  }
  if (button.dataset.wishlist) {
    const product = products.find((item) => item.id === button.dataset.wishlist)
    if (wishlist.has(product.id)) wishlist.delete(product.id)
    else wishlist.add(product.id)
    persistProductSet(wishlistKey, wishlist)
    syncProductButtons(product)
    if (button.closest('#wishlist-dialog')) {
      refreshWishlist()
      document.querySelector('#wishlist-dialog .dialog-head button').focus()
    } else {
      showToast(wishlist.has(product.id) ? `${product.name} disimpan ke favorit.` : `${product.name} dihapus dari favorit.`)
    }
  }
  if (button.dataset.quantityStep) {
    const row = button.closest('[data-cart-product]')
    const id = row.dataset.cartProduct
    const quantity = cart.get(id) + Number(button.dataset.quantityStep)
    if (quantity < 1 || quantity > maxQuantity) return
    cart.set(id, quantity)
    persistProductSet(cartKey, cart)
    row.querySelector('output').value = quantity
    row.querySelector('[data-quantity-step="-1"]').disabled = quantity === 1
    row.querySelector('[data-quantity-step="1"]').disabled = quantity === maxQuantity
    if (button.disabled) row.querySelector('[data-quantity-step]:not(:disabled)').focus()
    updateCartButton()
  }
  if (button.dataset.add || button.dataset.remove) {
    const product = products.find((item) => item.id === (button.dataset.add || button.dataset.remove))
    if (cart.has(product.id)) cart.delete(product.id)
    else cart.set(product.id, 1)
    persistProductSet(cartKey, cart)
    updateCartButton()
    syncProductButtons(product)
    if (button.dataset.remove) {
      if (cart.size) button.closest('[data-cart-product]').remove()
      else refreshCart()
      const dialog = document.querySelector('#cart-dialog')
      const nextAction = dialog.querySelector('.cart-remove, .cart-empty a') || dialog.querySelector('.dialog-head button')
      nextAction.focus()
    } else {
      showToast(cart.has(product.id) ? `${product.name} ditambahkan ke keranjang.` : `${product.name} dihapus dari keranjang.`)
    }
  }
  if (button.id === 'checkout-edit') showCheckoutReview(null)
  if (button.id === 'admin-logout' || button.id === 'admin-mfa-back') {
    clearAdminSession()
    render()
  }
  if (['admin-refresh', 'admin-prev', 'admin-next'].includes(button.id)) {
    const offset = adminOffset + ({ 'admin-prev': -25, 'admin-next': 25 }[button.id] || 0)
    loadAdminOrders(offset).catch(adminError)
  }
})

app.addEventListener('input', (event) => {
  if (event.target.id === 'checkout-whatsapp') event.target.setCustomValidity('')
  if (event.target.id === 'api-key') {
    event.target.removeAttribute('aria-invalid')
    const feedback = document.querySelector('#api-key-feedback')
    feedback.textContent = ''
    delete feedback.dataset.state
    document.querySelector('#api-usage-result').innerHTML = ''
  }
  if (event.target.id === 'catalog-search') {
    query = event.target.value
    refreshProducts()
  }
})

app.addEventListener('submit', async (event) => {
  const form = event.target
  if (form.matches('#proof-form')) {
    event.preventDefault()
    await submitPaymentProof(form)
    return
  }
  if (form.id === 'checkout-form') {
    event.preventDefault()
    if (checkoutBusy || !cart.size) return
    const contact = checkoutContact()
    if (!contact) return
    if (document.querySelector('#checkout-review').hidden) {
      showCheckoutReview(contact)
      return
    }
    const items = products.filter((product) => cart.has(product.id))
      .map((product) => ({ id: product.id, quantity: cart.get(product.id), unitPrice: product.price }))
      .sort((a, b) => a.id.localeCompare(b.id))
    const subtotal = cartMonthlyTotal()
    const fingerprint = JSON.stringify({ items, subtotal, contact })
    if (checkoutAttempt?.fingerprint !== fingerprint) {
      checkoutAttempt = { fingerprint, requestId: crypto.randomUUID() }
    }
    const dialog = document.querySelector('#cart-dialog')
    const close = dialog.querySelector('.dialog-head button')
    const submit = form.querySelector('#checkout')
    const feedback = form.querySelector('#cart-feedback')
    checkoutBusy = true
    close.disabled = true
    form.querySelector('.cart-scroll').inert = true
    submit.disabled = true
    feedback.textContent = 'Membuat pesanan…'
    try {
      const requestId = checkoutAttempt.requestId
      const order = await orderRequest('create', { ...contact, items, subtotal, requestId })
      proofCheckoutTokens.set(order.id, requestId)
      try { sessionStorage.setItem(`premify-proof:${order.id}`, requestId) } catch { /* The current page still has the token in memory. */ }
      checkoutAttempt = undefined
      cart.clear()
      persistProductSet(cartKey, cart)
      tracking = order.id
      trackedOrder = order
      trackingError = ''
      trackingVersion++
      try { sessionStorage.setItem('premify-order-code', tracking) } catch { /* Optional on refresh. */ }
      if (dialog.open) dialog.close()
      if (location.hash === '#status') {
        render()
        scheduleTrackingCheck(tracking)
      }
      else location.hash = 'status'
    } catch (error) {
      feedback.textContent = error.message
      if ([400, 409].includes(error.status)) {
        const refreshed = await loadCatalog().then(() => true, () => false)
        const updatedPrices = new Map(products.map((product) => [product.id, product.price]))
        if (refreshed && dialog.open && items.some(({ id, unitPrice }) => updatedPrices.get(id) !== unitPrice)) {
          checkoutAttempt = undefined
          refreshCart()
          const emailInput = dialog.querySelector('#checkout-email')
          if (emailInput) {
            emailInput.value = contact.email
            dialog.querySelector('#checkout-whatsapp').value = contact.whatsapp
            showCheckoutReview(contact)
            dialog.querySelector('#cart-feedback').textContent = 'Keranjang diperbarui. Periksa kembali produk dan total sebelum membuat pesanan.'
          }
        }
      }
    } finally {
      checkoutBusy = false
      close.disabled = false
      form.querySelector('.cart-scroll').inert = false
      submit.disabled = false
    }
    return
  }
  if (form.id === 'admin-catalog-form') {
    event.preventDefault()
    if (form.querySelector('[type="submit"]').disabled) return
    const fields = Object.fromEntries(new FormData(form))
    const product = adminSection === 'products'
    const image = product && !fields.removeImage ? catalogImageDrafts.get(form)?.image : undefined
    if (product) {
      fields.price = Number(fields.price)
      fields.removeImage = Boolean(fields.removeImage)
    }
    await saveCatalog(product ? 'save-product' : 'save-category',
      { ...catalogEditing, ...fields }, product ? 'Produk disimpan.' : 'Kategori disimpan.', image)
    return
  }
  if (form.id === 'admin-login' || form.dataset.confirmOrder) {
    event.preventDefault()
    const button = form.querySelector('button[type="submit"], .admin-primary')
    if (button.disabled) return
    button.disabled = true
    const fields = new FormData(form)
    try {
      if (form.id === 'admin-login') {
        const challenge = adminChallenge
        const response = challenge
          ? await orderRequest('admin-verify', { factorId: challenge.factorId, code: fields.get('code') }, challenge.token)
          : await orderRequest('admin-login', { password: fields.get('password'), setupCode: fields.get('setupCode') })
        if (location.hash !== adminRoute) return
        if (!challenge) {
          adminChallenge = response
          render()
          app.querySelector('[name="code"]').focus()
          return
        }
        adminChallenge = undefined
        adminToken = response.token
        render()
        await loadAdminOrders(0)
      } else {
        await orderRequest('confirm', {
          id: form.dataset.confirmOrder, amount: Number(fields.get('amount')), reference: fields.get('reference'),
        }, adminToken)
        await loadAdminOrders(adminOffset, 'Pembayaran dikonfirmasi.')
      }
    } catch (error) {
      adminError(error)
    } finally {
      button.disabled = false
    }
    return
  }
  if (event.target.id === 'api-key-form') {
    event.preventDefault()
    await checkApiKey(form)
    return
  }
  if (event.target.id === 'track-form') {
    event.preventDefault()
    await trackOrder(new FormData(form).get('code').trim().toLowerCase())
  }
})

app.addEventListener('change', (event) => {
  const input = event.target
  if (input.id === 'catalog-product-image') prepareCatalogImage(input)
  if (input.name === 'removeImage' && input.form?.id === 'admin-catalog-form') {
    if (input.checked) {
      const fileField = input.form.querySelector('#catalog-product-image')
      fileField.value = ''
      prepareCatalogImage(fileField)
    } else updateCatalogImagePreview(input.form)
  }
})

app.addEventListener('error', (event) => {
  if (event.target.matches('img.product-photo, img[data-product-preview]')) event.target.hidden = true
}, true)

app.addEventListener('scroll', (event) => {
  if (event.target.id === 'product-grid') updateCarousel()
}, true)

app.addEventListener('cancel', (event) => {
  if (event.target.id === 'cart-dialog' && checkoutBusy) event.preventDefault()
}, true)

function navigate() {
  const route = location.hash
  clearTimeout(trackingTimer)
  trackingVersion++
  const section = ['#kategori', '#katalog', '#pilihan'].includes(route) ? route : null
  if (!section || !document.querySelector(section)) render()
  document.querySelectorAll('nav a').forEach((link) => {
    if (link.hash === (route || '#toko') && !link.dataset.categoryLink) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  })
  updateCarousel()
  if (section) document.querySelector(section).scrollIntoView()
  else window.scrollTo(0, 0)
  updateHeader()
  if (route === '#status' && tracking && supabaseConfigured) trackOrder(tracking)
  if (route === adminRoute && adminToken) {
    if (adminSection === 'orders') loadAdminOrders().catch(adminError)
    else if (!adminCatalog) loadAdminCatalog()
  }
  if (route !== adminRoute && catalogState === 'idle') loadCatalog().catch(() => {})
}

function introProgress() {
  const intro = document.querySelector('.intro')
  if (!intro) return null
  const distance = intro.offsetHeight - intro.querySelector('.hero').offsetHeight
  if (distance <= 0) return null
  const start = window.scrollY + intro.getBoundingClientRect().top
  const scenes = Array.from(intro.querySelectorAll('.intro-scene'))
  const last = scenes.length - 1
  const step = Math.max(0, Math.min(last, Math.round((window.scrollY - start) / distance * last)))
  return { scenes, last, step, start, distance }
}

function updateIntro() {
  const progress = introProgress()
  if (!progress || progress.scenes[progress.step].classList.contains('is-current')) return
  const { scenes, step } = progress
  scenes.forEach((scene, index) => scene.classList.toggle('is-current', index === step))
  document.querySelector('.intro-dot[aria-current]')?.removeAttribute('aria-current')
  document.querySelector(`[data-intro-step="${step}"]`).setAttribute('aria-current', 'step')
  typeIntroCopy(scenes[step])
}

function typeIntroCopy(scene) {
  cancelAnimationFrame(introTypingFrame)
  const paragraph = scene.querySelector('[data-typing-delay]')
  if (!paragraph || matchMedia('(prefers-reduced-motion: reduce)').matches) return

  const typed = paragraph.querySelector('.intro-typed')
  const pending = paragraph.querySelector('.intro-pending')
  const copy = Array.from(paragraph.querySelector('.intro-readable').textContent)
  typed.textContent = ''
  pending.textContent = copy.join('')
  paragraph.dataset.typing = ''

  const start = performance.now() + Number(paragraph.dataset.typingDelay)
  let visible = 0
  function reveal(now) {
    const count = Math.min(copy.length, Math.max(0, Math.floor((now - start) / 25) + 1))
    if (count > visible) {
      typed.textContent = copy.slice(0, count).join('')
      pending.textContent = copy.slice(count).join('')
      visible = count
    }
    if (count < copy.length) introTypingFrame = requestAnimationFrame(reveal)
    else delete paragraph.dataset.typing
  }
  introTypingFrame = requestAnimationFrame(reveal)
}

function goToIntroStep(step) {
  const progress = introProgress()
  if (!progress) return
  const { last, start, distance } = progress
  window.scrollTo({ top: start + distance * step / last, behavior: 'smooth' })
}

function updateHeader() {
  const header = document.querySelector('.header')
  if (header) header.classList.toggle('is-compact', !header.classList.contains('header-store') || window.scrollY > 10)
  updateIntro()
}

window.addEventListener('resize', updateCarousel)
window.addEventListener('resize', updateIntro)
window.addEventListener('scroll', updateHeader, { passive: true })
window.addEventListener('hashchange', navigate)
navigate()

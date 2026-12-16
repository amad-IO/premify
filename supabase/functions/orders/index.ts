import { readReceipt, receiptMime, receiptReviewReason } from './receipt.ts'

const projectUrl = Deno.env.get('SUPABASE_URL')!
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ||
  JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}').default
const publicKey = Deno.env.get('SUPABASE_ANON_KEY') ||
  JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') || '{}').default
const adminIds = new Set((Deno.env.get('PREMIFY_ADMIN_IDS') || '').split(',').map((id) => id.trim()).filter(Boolean))
const origins = new Set((Deno.env.get('PREMIFY_ORIGINS') || '').split(',').map((origin) => origin.trim()))
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const orderFields = 'id,items,subtotal,unique_code,payable_amount,status,created_at,proof_status'
const proofFields = `${orderFields},proof_attempts,proof_details`
const adminFields = `${orderFields},email,whatsapp,paid_at,payment_reference,proof_details`
const proofBucket = 'payment-proofs'
const catalogImageBucket = 'product-images'
const catalogImageLimit = 1024 * 1024
const uploadLimit = 4 * 1024 * 1024
const proofAttemptLimit = 3
const serviceHeaders = {
  apikey: serviceKey,
  ...(serviceKey.startsWith('eyJ') ? { Authorization: `Bearer ${serviceKey}` } : {}),
}

class RequestError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

async function database(path: string, init: RequestInit = {}, duplicateMessage = 'Referensi transaksi sudah digunakan.') {
  const response = await fetch(`${projectUrl}/rest/v1/${path}`, {
    ...init,
    headers: {
      ...serviceHeaders,
      'Content-Type': 'application/json',
      ...init.headers,
    },
  })
  const data = await response.json()
  if (!response.ok) {
    if (data.code === '23505') throw new RequestError(duplicateMessage, 409)
    if (data.code === '23503') throw new RequestError('Kategori produk tidak tersedia.', 400)
    if (data.code === 'PT409' || data.code === 'PT400') throw new RequestError(data.message, response.status)
    throw new Error('Database request failed')
  }
  return data
}

function customerOrder(order: Record<string, unknown> & {
  proof_details?: Parameters<typeof receiptReviewReason>[0]
  proof_attempts?: number
  payable_amount: number
}) {
  return {
    ...Object.fromEntries(orderFields.split(',').map((field) => [field, order[field]])),
    proof_review_reason: order.proof_status === 'review'
      ? receiptReviewReason(order.proof_details ?? null, order.payable_amount)
      : null,
    proof_can_retry: order.status === 'pending' && order.proof_status !== 'matched' &&
      (order.proof_attempts ?? 0) < proofAttemptLimit,
  }
}

async function adminIdentity(request: Request) {
  const authorization = request.headers.get('Authorization')
  if (!authorization?.startsWith('Bearer ')) throw new RequestError('Silakan masuk sebagai admin.', 401)
  const response = await fetch(`${projectUrl}/auth/v1/user`, { headers: { apikey: publicKey, authorization } })
  if (!response.ok) throw new RequestError('Sesi admin tidak berlaku.', 401)
  const user = await response.json()
  if (typeof user.id !== 'string' || !uuidPattern.test(user.id) || !adminIds.has(user.id)) {
    throw new RequestError('Akun ini tidak memiliki akses admin.', 403)
  }
  return { user, authorization }
}

async function requireAdmin(request: Request) {
  const { user, authorization } = await adminIdentity(request)
  // Auth has already validated this exact bearer token.
  let level
  try {
    const payload = authorization.slice(7).split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    level = JSON.parse(atob(payload)).aal
  } catch { /* Invalid claims must fail closed. */ }
  if (level !== 'aal2') throw new RequestError('Verifikasi authenticator diperlukan.', 403)
  return user.id as string
}

async function adminAuth(path: string, body: Record<string, unknown>, authorization?: string) {
  const response = await fetch(`${projectUrl}/auth/v1/${path}`, {
    method: 'POST',
    headers: { apikey: publicKey, 'Content-Type': 'application/json', ...(authorization ? { authorization } : {}) },
    body: JSON.stringify(body),
  })
  if (response.status === 429) throw new RequestError('Terlalu banyak percobaan. Coba lagi nanti.', 429)
  if (!response.ok) throw new RequestError('Kata sandi atau kode authenticator tidak valid.', 400)
  return response.json()
}

async function startAdminLogin(body: Record<string, unknown>) {
  const [id] = adminIds
  if (adminIds.size !== 1 || !uuidPattern.test(id)) {
    throw new RequestError('Akun login admin belum dikonfigurasi.', 503)
  }
  if (typeof body.password !== 'string' || body.password.length < 1 || body.password.length > 1024) {
    throw new RequestError('Masukkan kata sandi admin.', 400)
  }
  const response = await fetch(`${projectUrl}/auth/v1/admin/users/${id}`, { headers: serviceHeaders })
  if (!response.ok) throw new RequestError('Akun login admin belum dikonfigurasi.', 503)
  const account = await response.json()
  if (!account.email) throw new RequestError('Akun login admin belum dikonfigurasi.', 503)
  const session = await adminAuth('token?grant_type=password', { email: account.email, password: body.password })
  if (session.user?.id !== id || typeof session.access_token !== 'string') {
    throw new RequestError('Sesi admin tidak berlaku.', 401)
  }
  const factors = Array.isArray(session.user.factors) ? session.user.factors : []
  const factor = factors.find((item: { factor_type: string; status: string }) =>
    item.factor_type === 'totp' && item.status === 'verified')
  if (factor) return { token: session.access_token, factorId: factor.id }

  const setupCode = Deno.env.get('PREMIFY_ADMIN_MFA_SETUP_CODE')
  if (!setupCode || setupCode.length < 32 || body.setupCode !== setupCode) {
    throw new RequestError('Authenticator belum aktif. Masukkan kode setup admin saat login pertama.', 400)
  }
  const authorization = `Bearer ${session.access_token}`
  for (const item of factors) {
    if (item.factor_type !== 'totp' || item.status !== 'unverified' || !uuidPattern.test(item.id)) continue
    await fetch(`${projectUrl}/auth/v1/factors/${item.id}`, {
      method: 'DELETE', headers: { apikey: publicKey, authorization },
    })
  }
  const enrollment = await adminAuth('factors', { factor_type: 'totp', issuer: 'Premify' }, authorization)
  return { token: session.access_token, factorId: enrollment.id, uri: enrollment.totp.uri }
}

async function verifyAdminLogin(request: Request, body: Record<string, unknown>) {
  const { authorization } = await adminIdentity(request)
  const { factorId, code } = body
  if (typeof factorId !== 'string' || !uuidPattern.test(factorId) ||
      typeof code !== 'string' || !/^\d{6}$/.test(code)) {
    throw new RequestError('Masukkan 6 digit dari aplikasi authenticator.', 400)
  }
  const path = `factors/${factorId}`
  const challenge = await adminAuth(`${path}/challenge`, {}, authorization)
  const session = await adminAuth(`${path}/verify`, { challenge_id: challenge.id, code }, authorization)
  return { token: session.access_token }
}

async function deleteCatalogImage(path: string) {
  try {
    const response = await fetch(`${projectUrl}/storage/v1/object/${catalogImageBucket}`, {
      method: 'DELETE',
      headers: { ...serviceHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefixes: [path] }),
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) console.warn('Product image cleanup failed', response.status)
  } catch {
    console.warn('Product image cleanup unavailable')
  }
}

async function uploadCatalogImage(path: string, image: File) {
  if (image.size > catalogImageLimit) throw new RequestError('Foto WebP maksimal 1 MB.', 413)
  const header = new Uint8Array(await image.slice(0, 20).arrayBuffer())
  const chunk = new TextDecoder().decode(header.slice(8, 16))
  if (header.length < 20 || receiptMime(header) !== 'image/webp' ||
      !['WEBPVP8 ', 'WEBPVP8L', 'WEBPVP8X'].includes(chunk) ||
      new DataView(header.buffer).getUint32(4, true) !== image.size - 8) {
    throw new RequestError('Foto harus berupa WebP yang valid.', 400)
  }
  const response = await fetch(`${projectUrl}/storage/v1/object/${catalogImageBucket}/${path}`, {
    method: 'POST',
    headers: { ...serviceHeaders, 'Content-Type': 'image/webp', 'Cache-Control': 'max-age=31536000' },
    body: image,
    signal: AbortSignal.timeout(10000),
  })
  if (!response.ok) throw new RequestError('Foto belum tersimpan. Silakan coba lagi.', 503)
}

async function changeCatalog(action: string, body: Record<string, unknown>, image?: File) {
  const { id, creating } = body
  if (typeof id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(id)) {
    throw new RequestError('Kode katalog tidak valid.', 400)
  }
  const isCategory = action === 'save-category'
  const table = isCategory ? 'categories' : 'products'
  let fields: Record<string, unknown>
  if (action === 'set-product-active') {
    if (typeof body.active !== 'boolean') throw new RequestError('Status produk tidak valid.', 400)
    fields = { active: body.active }
  } else {
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    const description = typeof body.description === 'string' ? body.description.trim() : ''
    if (!name || name.length > 80 || description.length > (isCategory ? 140 : 500) || typeof creating !== 'boolean') {
      throw new RequestError('Periksa nama dan deskripsi katalog.', 400)
    }
    fields = { name, description }
    if (!isCategory) {
      const { category_id, price } = body
      if (typeof category_id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(category_id) ||
          typeof price !== 'number' || !Number.isInteger(price) || price < 1 || price > 2_147_483_647) {
        throw new RequestError('Pilih kategori dan masukkan harga bulanan dalam rupiah.', 400)
      }
      Object.assign(fields, { category_id, price })
    }
  }

  const insert = action !== 'set-product-active' && creating === true
  const changeImage = action === 'save-product' && (image || body.removeImage === true)
  const existingImage = async () => {
    const [product] = await database(`products?id=eq.${id}&select=image_path`)
    if (!product) throw new RequestError('Produk tidak ditemukan.', 404)
    return product.image_path as string | null
  }
  let previousPath: string | null = null
  let target = insert ? table : `${table}?id=eq.${id}`
  if (changeImage && !insert) {
    previousPath = await existingImage()
    // Concurrent replacements must not delete an image selected by the other edit.
    target += previousPath ? `&image_path=eq.${encodeURIComponent(previousPath)}` : '&image_path=is.null'
  }
  const newPath = image ? `${id}/${crypto.randomUUID()}.webp` : null
  if (changeImage) fields.image_path = newPath
  if (newPath && image) await uploadCatalogImage(newPath, image)

  try {
    const [item] = await database(target, {
      method: insert ? 'POST' : 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify(insert ? { id, ...fields } : fields),
    }, isCategory ? 'Nama atau kode kategori sudah digunakan.' : 'Kode produk sudah digunakan. Muat ulang daftar produk.')
    if (!item) {
      if (changeImage) throw new RequestError('Foto sudah diubah di sesi lain. Buka ulang produk lalu coba lagi.', 409)
      throw new RequestError('Data katalog tidak ditemukan.', 404)
    }
    if (previousPath) await deleteCatalogImage(previousPath)
    return item
  } catch (error) {
    if (newPath) {
      if (error instanceof RequestError) await deleteCatalogImage(newPath)
      else {
        // A network failure can obscure a committed update. Delete only after checking.
        const currentPath = await existingImage().catch((error) => error instanceof RequestError && error.status === 404 ? null : undefined)
        if (currentPath !== undefined && currentPath !== newPath) await deleteCatalogImage(newPath)
      }
    }
    throw error
  }
}

async function uploadProof(request: Request) {
  const aiKey = Deno.env.get('PREMIFY_RECEIPT_AI_KEY')
  if (!aiKey) throw new RequestError('Pemeriksaan bukti belum tersedia. Hubungi admin.', 503)
  if (Number(request.headers.get('Content-Length')) > uploadLimit + 8192) {
    throw new RequestError('Ukuran gambar maksimal 4 MB.', 413)
  }
  const form = await request.formData().catch(() => null)
  const id = form?.get('id')
  const email = form?.get('email')
  const checkoutToken = form?.get('checkout_token')
  const file = form?.get('proof')
  const hasEmail = typeof email === 'string' && email.trim().length > 0 && email.length <= 254
  const hasToken = typeof checkoutToken === 'string' && uuidPattern.test(checkoutToken)
  if (typeof id !== 'string' || !uuidPattern.test(id) || !(hasEmail || hasToken) || !(file instanceof File)) {
    throw new RequestError('Lengkapi verifikasi pesanan dan gambar bukti pembayaran.', 400)
  }
  if (file.size > uploadLimit) throw new RequestError('Ukuran gambar maksimal 4 MB.', 413)
  const bytes = new Uint8Array(await file.arrayBuffer())
  const mime = receiptMime(bytes)
  if (!mime) throw new RequestError('Gunakan gambar JPG, PNG, atau WebP.', 400)

  const [order] = await database(`orders?id=eq.${id}&select=${orderFields},request_id,email,proof_attempts,proof_checked_at`)
  const verified = order && ((hasToken && order.request_id === checkoutToken) ||
    (hasEmail && order.email.trim().toLowerCase() === email.trim().toLowerCase()))
  if (!verified) {
    throw new RequestError('Pesanan atau verifikasinya tidak cocok.', 404)
  }
  if (order.status !== 'pending' || order.proof_status === 'matched') {
    throw new RequestError('Pesanan ini sudah tidak menerima unggahan bukti.', 409)
  }
  if (order.proof_status === 'checking' && Date.now() - Date.parse(order.proof_checked_at) < 120000) {
    throw new RequestError('Bukti sebelumnya sedang diperiksa.', 409)
  }
  if (order.proof_attempts >= proofAttemptLimit) throw new RequestError('Batas unggahan tercapai. Hubungi admin.', 409)

  const attempt = order.proof_attempts + 1
  const path = `${id}/${attempt}`
  const [claimed] = await database(
    `orders?id=eq.${id}&status=eq.pending&proof_attempts=eq.${order.proof_attempts}&select=id`, {
      method: 'PATCH',
      headers: { Prefer: 'return=representation' },
      body: JSON.stringify({ proof_status: 'checking', proof_attempts: attempt, proof_checked_at: new Date().toISOString() }),
    },
  )
  if (!claimed) throw new RequestError('Pesanan sedang diperbarui. Silakan cek kembali statusnya.', 409)

  const update = (fields: Record<string, unknown>) => database(
    `orders?id=eq.${id}&proof_attempts=eq.${attempt}&select=${proofFields}`, {
      method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify(fields),
    },
  )
  try {
    const storage = await fetch(`${projectUrl}/storage/v1/object/${proofBucket}/${path}`, {
      method: 'POST', headers: { ...serviceHeaders, 'Content-Type': mime },
      body: new Blob([bytes], { type: mime }),
      signal: AbortSignal.timeout(8000),
    })
    if (!storage.ok) throw new Error('Receipt upload failed')
  } catch {
    await update({ proof_status: 'failed' })
    throw new RequestError('Bukti belum tersimpan. Silakan coba lagi.', 503)
  }
  await update({ proof_path: path, proof_details: null })

  let receipt = null
  try { receipt = await readReceipt(bytes, mime, aiKey) } catch { /* The uploaded proof remains available to the admin. */ }
  const [updated] = await update({
    proof_status: receiptReviewReason(receipt, order.payable_amount) === null ? 'matched' : 'review',
    proof_details: receipt,
  })
  if (!updated) throw new RequestError('Status bukti berubah. Silakan cek kembali pesanan.', 409)
  return customerOrder(updated)
}

export async function handleRequest(request: Request) {
  const origin = request.headers.get('Origin')
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'apikey, authorization, content-type',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  }
  const json = (data: unknown, status = 200) => Response.json(data, { status, headers })
  if (origin && !origins.has(origin)) return json({ error: 'Origin tidak diizinkan.' }, 403)
  if (origin) headers['Access-Control-Allow-Origin'] = origin
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
  if (request.method !== 'POST') return json({ error: 'Metode tidak didukung.' }, 405)

  try {
    if (new URL(request.url).searchParams.get('action') === 'save-product-photo') {
      await requireAdmin(request)
      if (Number(request.headers.get('Content-Length')) > catalogImageLimit + 8192) {
        throw new RequestError('Foto WebP maksimal 1 MB.', 413)
      }
      const form = await request.formData().catch(() => null)
      const details = form?.get('details')
      const image = form?.get('image')
      if (typeof details !== 'string' || details.length > 4096 || !(image instanceof File)) {
        throw new RequestError('Data produk atau foto tidak valid.', 400)
      }
      let fields
      try { fields = JSON.parse(details) } catch { throw new RequestError('Data produk tidak valid.', 400) }
      if (!fields || typeof fields !== 'object' || Array.isArray(fields) || fields.removeImage) {
        throw new RequestError('Data produk atau foto tidak valid.', 400)
      }
      return json(await changeCatalog('save-product', fields, image))
    }
    if (request.headers.get('Content-Type')?.startsWith('multipart/form-data')) return json(await uploadProof(request))
    const raw = await request.text()
    if (raw.length > 12_000) throw new RequestError('Data pesanan terlalu besar.', 413)
    let body
    try { body = JSON.parse(raw) } catch { throw new RequestError('Data tidak valid.', 400) }
    if (!body || typeof body !== 'object') throw new RequestError('Data tidak valid.', 400)

    if (body.action === 'admin-login') return json(await startAdminLogin(body))
    if (body.action === 'admin-verify') return json(await verifyAdminLogin(request, body))

    if (body.action === 'catalog' || body.action === 'catalog-admin') {
      const includeInactive = body.action === 'catalog-admin'
      if (includeInactive) await requireAdmin(request)
      return json(await database('rpc/get_premify_catalog', {
        method: 'POST', body: JSON.stringify({ p_include_inactive: includeInactive }),
      }))
    }

    if (['save-product', 'save-category', 'set-product-active'].includes(body.action)) {
      await requireAdmin(request)
      return json(await changeCatalog(body.action, body))
    }

    if (body.action === 'create') {
      const email = typeof body.email === 'string' ? body.email.trim() : ''
      const whatsapp = typeof body.whatsapp === 'string' ? body.whatsapp.trim() : ''
      const validPhone = whatsapp.startsWith('+62') ? /^\+628\d{7,11}$/.test(whatsapp) : /^\+[1-9]\d{7,14}$/.test(whatsapp)
      if (email.length > 254 || !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email) || !validPhone ||
          typeof body.requestId !== 'string' || !uuidPattern.test(body.requestId) ||
          !Number.isSafeInteger(body.subtotal) || body.subtotal < 1 ||
          !Array.isArray(body.items) || body.items.length < 1 || body.items.length > 30) {
        throw new RequestError('Periksa rincian pesanan, email, dan nomor WhatsApp.', 400)
      }
      const seen = new Set<string>()
      const items = body.items.map((item) => {
        if (!item || typeof item.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(item.id) ||
            !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 99 || seen.has(item.id) ||
            (item.unitPrice !== undefined && (!Number.isInteger(item.unitPrice) || item.unitPrice < 1 || item.unitPrice > 2_147_483_647))) {
          throw new RequestError('Jumlah setiap produk harus antara 1 dan 99.', 400)
        }
        seen.add(item.id)
        return { id: item.id as string, quantity: item.quantity as number, unitPrice: item.unitPrice as number | undefined }
      }).sort((a, b) => a.id.localeCompare(b.id))
      const result = await database('rpc/create_premify_order', {
        method: 'POST',
        body: JSON.stringify({
          p_request_id: body.requestId, p_items: items, p_email: email, p_whatsapp: whatsapp,
          p_expected_subtotal: body.subtotal,
        }),
      })
      const order = Array.isArray(result) ? result[0] : result
      if (!order?.id) throw new Error('Database returned no order')
      return json(customerOrder(order), 201)
    }

    if (body.action === 'track') {
      if (typeof body.id !== 'string' || !uuidPattern.test(body.id)) throw new RequestError('Kode pesanan tidak valid.', 400)
      const [order] = await database(`orders?id=eq.${body.id}&select=${proofFields}`)
      if (!order) throw new RequestError('Pesanan tidak ditemukan.', 404)
      return json(customerOrder(order))
    }

    if (body.action === 'list' || body.action === 'confirm' || body.action === 'view-proof') {
      const adminId = await requireAdmin(request)
      if (body.action === 'list') {
        const offset = body.offset ?? 0
        if (!Number.isSafeInteger(offset) || offset < 0) throw new RequestError('Halaman tidak valid.', 400)
        const rows = await database(`orders?select=${adminFields}&order=created_at.desc,id.desc&offset=${offset}&limit=26`)
        return json({ orders: rows.slice(0, 25), hasMore: rows.length > 25 })
      }
      if (body.action === 'view-proof') {
        if (typeof body.id !== 'string' || !uuidPattern.test(body.id)) throw new RequestError('Kode pesanan tidak valid.', 400)
        const [order] = await database(`orders?id=eq.${body.id}&select=proof_path`)
        const path = order?.proof_path
        if (typeof path !== 'string' || ![1, 2, 3].some((attempt) => path === `${body.id}/${attempt}`)) {
          throw new RequestError('Bukti pembayaran belum tersedia.', 404)
        }
        const response = await fetch(`${projectUrl}/storage/v1/object/sign/${proofBucket}/${path}`, {
          method: 'POST',
          headers: { ...serviceHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify({ expiresIn: 120 }),
        })
        if (!response.ok) throw new Error('Receipt URL unavailable')
        const { signedURL } = await response.json()
        if (typeof signedURL !== 'string' || !signedURL.startsWith(`/object/sign/${proofBucket}/${path}?`)) {
          throw new Error('Invalid receipt URL')
        }
        return json({ path: `/storage/v1${signedURL}` })
      }
      const reference = typeof body.reference === 'string' ? body.reference.trim().toUpperCase() : ''
      if (typeof body.id !== 'string' || !uuidPattern.test(body.id) ||
          !Number.isSafeInteger(body.amount) || body.amount <= 0 || !/^[A-Z0-9./_-]{3,100}$/.test(reference)) {
        throw new RequestError('Masukkan nominal masuk dan referensi transaksi yang valid.', 400)
      }
      const [order] = await database(
        `orders?id=eq.${body.id}&status=eq.pending&payable_amount=eq.${body.amount}&select=${adminFields}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: JSON.stringify({ status: 'paid', paid_at: new Date().toISOString(), payment_reference: reference, confirmed_by: adminId }),
        },
      )
      if (order) return json(order)
      const [existing] = await database(`orders?id=eq.${body.id}&select=${adminFields}`)
      if (existing?.status === 'paid' && existing.payment_reference === reference && existing.payable_amount === body.amount) {
        return json(existing)
      }
      throw new RequestError('Pesanan tidak menunggu pembayaran atau nominal masuk berbeda.', 409)
    }

    return json({ error: 'Aksi tidak dikenal.' }, 400)
  } catch (error) {
    if (error instanceof RequestError) return json({ error: error.message }, error.status)
    return json({ error: 'Layanan pesanan sedang tidak tersedia. Coba lagi.' }, 503)
  }
}

if (import.meta.main) Deno.serve(handleRequest)

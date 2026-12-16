const projectUrl = (import.meta.env.VITE_SUPABASE_URL || '').trim().replace(/\/$/, '')
const publishableKey = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || '').trim()
export const supabaseConfigured = Boolean(projectUrl && publishableKey)

async function call(path, body, token) {
  if (!supabaseConfigured) throw new Error('Koneksi Supabase belum dikonfigurasi.')
  const upload = body instanceof FormData
  let response
  try {
    response = await fetch(projectUrl + path, {
      method: 'POST',
      headers: {
        ...(upload ? {} : { 'Content-Type': 'application/json' }),
        apikey: publishableKey,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: upload ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(upload ? 45000 : 15000),
    })
  } catch {
    throw new Error('Koneksi ke server terputus. Coba lagi.')
  }
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    const error = new Error(data.error || (response.status === 401 ? 'Sesi tidak berlaku.' : 'Permintaan gagal. Periksa data dan coba lagi.'))
    error.status = response.status
    throw error
  }
  return data
}

export function orderRequest(action, body = {}, token) {
  return call('/functions/v1/orders', { action, ...body }, token)
}

export function saveProductWithImage(details, image, token) {
  const form = new FormData()
  form.set('details', JSON.stringify(details))
  form.set('image', image, 'product.webp')
  return call('/functions/v1/orders?action=save-product-photo', form, token)
}

export function productImageUrl(path) {
  if (!projectUrl || typeof path !== 'string' || !/^[a-z0-9-]{1,40}\/[0-9a-f-]{36}\.webp$/.test(path)) return ''
  return `${projectUrl}/storage/v1/object/public/product-images/${path}`
}

export function uploadPaymentProof(form) {
  return call('/functions/v1/orders', form)
}

export async function paymentProofUrl(id, token) {
  const { path } = await orderRequest('view-proof', { id }, token)
  return projectUrl + path
}

export function apiKeyUsage(apiKey) {
  return call('/functions/v1/api-usage', { apiKey })
}

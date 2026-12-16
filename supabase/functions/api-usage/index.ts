const usageUrl = 'https://api.aisubs.id/v1/usage'
const allowedOrigins = new Set((Deno.env.get('PREMIFY_ORIGINS') || '').split(',').map((origin) => origin.trim()))

function usageFields(value: unknown, keys: string[]) {
  if (!value || typeof value !== 'object') return null
  const source = value as Record<string, unknown>
  const fields: Record<string, string> = {}
  for (const key of keys) {
    const field = source[key]
    if (typeof field === 'string' && field.trim() && field.length <= 200) fields[key] = field.trim()
    else if (typeof field === 'number' && Number.isFinite(field)) fields[key] = String(field)
  }
  return fields
}

export async function handleUsage(request: Request) {
  const origin = request.headers.get('Origin')
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'apikey, content-type',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  }
  const json = (value: unknown, status = 200) => Response.json(value, { status, headers })
  if (origin && !allowedOrigins.has(origin)) return json({ error: 'Origin tidak diizinkan.' }, 403)
  if (origin) headers['Access-Control-Allow-Origin'] = origin
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
  if (request.method !== 'POST') return json({ error: 'Metode tidak didukung.' }, 405)

  let apiKey: unknown
  try {
    const raw = await request.text()
    if (raw.length > 1024) return json({ error: 'Data permintaan terlalu besar.' }, 413)
    apiKey = JSON.parse(raw)?.apiKey
  } catch {
    return json({ error: 'Data permintaan tidak valid.' }, 400)
  }
  if (typeof apiKey !== 'string' || !/^sk-[A-Za-z0-9_-]{1,253}$/.test(apiKey)) {
    return json({ error: 'Masukkan API key berawalan sk-.' }, 400)
  }

  try {
    const upstream = await fetch(usageUrl, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    })
    if ([401, 403].includes(upstream.status)) return json({ error: 'API key ditolak. Periksa kembali key Anda.' }, 401)
    if (upstream.status === 429) return json({ error: 'Terlalu banyak permintaan. Silakan coba lagi nanti.' }, 429)
    if (!upstream.ok) return json({ error: 'Layanan cek kuota sedang tidak tersedia.' }, 502)

    const data = await upstream.json()
    const tokens = usageFields(data?.tokens, ['remaining', 'total', 'used', 'used_percent'])
    if (tokens?.remaining === undefined) return json({ error: 'Data sisa token tidak tersedia.' }, 502)
    const credit = usageFields(data?.credit, ['remaining', 'total', 'used', 'rate'])
    const packageInfo = usageFields(data, ['package'])
    return json({ package: packageInfo?.package, tokens, credit })
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      return json({ error: 'Layanan cek kuota belum merespons. Silakan coba lagi.' }, 504)
    }
    return json({ error: 'Data kuota tidak dapat diambil.' }, 502)
  }
}

if (import.meta.main) Deno.serve(handleUsage)

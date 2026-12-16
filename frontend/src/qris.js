import QRCode from 'qrcode'
const merchantPayload = (import.meta.env.VITE_QRIS_MERCHANT_PAYLOAD || '').trim()

function checksum(payload) {
  let crc = 0xffff
  for (const byte of new TextEncoder().encode(payload)) {
    crc ^= byte << 8
    for (let bit = 0; bit < 8; bit++) {
      crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff
    }
  }
  return crc.toString(16).padStart(4, '0').toUpperCase()
}

export function qrisPayload(amount) {
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 9_999_999_999_999) throw new Error('Nominal QRIS tidak valid.')
  const fields = new Map()
  for (let offset = 0; offset < merchantPayload.length;) {
    const id = merchantPayload.slice(offset, offset + 2)
    const length = Number(merchantPayload.slice(offset + 2, offset + 4))
    const end = offset + 4 + length
    if (!length || end > merchantPayload.length || fields.has(id)) throw new Error('QRIS merchant tidak valid.')
    fields.set(id, merchantPayload.slice(offset + 4, end))
    offset = end
  }
  if (fields.get('01') !== '11' || fields.get('53') !== '360' || fields.has('54') ||
      !merchantPayload.endsWith(`6304${checksum(merchantPayload.slice(0, -4))}`)) {
    throw new Error('QRIS merchant tidak valid.')
  }
  fields.set('01', '12')
  fields.set('54', String(amount))
  fields.delete('63')
  const body = [...fields.keys()].sort().map((id) => {
    const value = fields.get(id)
    return `${id}${String(value.length).padStart(2, '0')}${value}`
  }).join('') + '6304'
  return body + checksum(body)
}

export function qrisImage(payload) {
  const { modules } = QRCode.create([{ data: payload, mode: 'byte' }], { errorCorrectionLevel: 'M' })
  const margin = 4
  const scale = 6
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = (modules.size + margin * 2) * scale
  const context = canvas.getContext('2d')
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.fillStyle = '#000'
  for (let row = 0; row < modules.size; row++) {
    for (let column = 0; column < modules.size; column++) {
      if (modules.get(row, column)) context.fillRect((column + margin) * scale, (row + margin) * scale, scale, scale)
    }
  }
  return canvas.toDataURL('image/png')
}

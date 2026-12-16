const inputLimit = 20 * 1024 * 1024
const outputLimit = 1024 * 1024
const orientations = [
  [1, 0, 0, 1], [-1, 0, 0, 1], [-1, 0, 0, -1], [1, 0, 0, -1],
  [0, 1, 1, 0], [0, 1, -1, 0], [0, -1, -1, 0], [0, -1, 1, 0],
]

async function decodeProductImage(file) {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    return { bitmap, orientation: 1 }
  } catch {
    const extension = file.name.toLowerCase().split('.').at(-1)
    if (extension === 'heic' || extension === 'heif' || /^image\/hei[cf]/.test(file.type)) {
      const { heicTo } = await import('heic-to/csp')
      return { bitmap: await heicTo({ blob: file, type: 'bitmap' }), orientation: 1 }
    }
    if (extension === 'tif' || extension === 'tiff' || file.type === 'image/tiff') {
      const { default: tiff } = await import('utif2')
      const bytes = await file.arrayBuffer()
      const pages = tiff.decode(bytes)
      const page = pages.find((item) => item.t256?.[0] > 0 && item.t257?.[0] > 0)
      if (!page || page.t256[0] * page.t257[0] > 50_000_000) throw new Error('Invalid TIFF dimensions')
      tiff.decodeImage(bytes, page, pages)
      const rgba = new ImageData(new Uint8ClampedArray(tiff.toRGBA8(page)), page.width, page.height)
      return { bitmap: await createImageBitmap(rgba), orientation: page.t274?.[0] ?? 1 }
    }
    if (extension === 'svg' || file.type === 'image/svg+xml') {
      const src = URL.createObjectURL(new Blob([file], { type: 'image/svg+xml' }))
      try {
        const bitmap = new Image()
        bitmap.src = src
        await bitmap.decode()
        return { bitmap, orientation: 1 }
      } finally {
        URL.revokeObjectURL(src)
      }
    }
    throw new Error('Unsupported image')
  }
}

export async function compressProductImage(file) {
  if (file.size > inputLimit) throw new Error('Pilih gambar yang ukurannya maksimal 20 MB.')
  const { bitmap, orientation } = await decodeProductImage(file).catch(() => {
    throw new Error('Gambar ini tidak dapat dibuka. Coba JPG, PNG, WebP, HEIC, atau TIFF.')
  })
  try {
    const { width, height } = bitmap
    if (!width || !height || width * height > 50_000_000) throw new Error('Resolusi gambar terlalu besar atau tidak valid.')
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Kompresi gambar tidak tersedia di browser ini.')
    const transform = orientations[orientation - 1] || orientations[0]
    const swap = transform[0] === 0
    for (const [edge, quality] of [[1600, 0.90], [1600, 0.78], [1200, 0.78], [800, 0.70]]) {
      const scale = Math.min(1, edge / Math.max(width, height))
      const w = Math.max(1, Math.round(width * scale))
      const h = Math.max(1, Math.round(height * scale))
      canvas.width = swap ? h : w
      canvas.height = swap ? w : h
      context.setTransform(...transform, canvas.width / 2, canvas.height / 2)
      context.imageSmoothingQuality = 'high'
      context.drawImage(bitmap, -w / 2, -h / 2, w, h)
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', quality))
      if (blob?.type !== 'image/webp') throw new Error('Browser ini tidak dapat membuat WebP. Coba Chrome atau Edge terbaru.')
      if (blob.size <= outputLimit) return blob
    }
    throw new Error('Foto belum bisa dikompres hingga 1 MB. Coba gambar dengan resolusi lebih kecil.')
  } finally {
    bitmap.close?.()
  }
}

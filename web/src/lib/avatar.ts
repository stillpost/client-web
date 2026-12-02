// Avatar preparation (specification §31.4). The picture is decoded and
// redrawn on a canvas, which discards embedded metadata (EXIF location,
// camera serials, ICC tags) by construction, then centre-cropped to a square
// and re-encoded under the relay's 64 KiB ceiling.

const SIZE = 384
const LIMIT = 65536

export interface PreparedAvatar {
  bytes: Uint8Array
  type: string
  url: string
}

export async function prepareAvatar(file: File): Promise<PreparedAvatar> {
  if (!file.type.startsWith('image/')) throw new Error('Choose an image file.')
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new Error('This image couldn’t be opened. Try a PNG, JPEG, or WebP.')
  }
  const side = Math.min(bitmap.width, bitmap.height)
  const out = Math.min(SIZE, side)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = out
  const ctx = canvas.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, out, out)
  bitmap.close()

  // WebP where the browser can encode it, JPEG otherwise; step quality and
  // size down until the result fits.
  for (const type of ['image/webp', 'image/jpeg']) {
    for (const [scale, q] of [[1, 0.86], [1, 0.72], [0.75, 0.72], [0.5, 0.7]] as const) {
      const c = scale === 1 ? canvas : shrink(canvas, Math.round(out * scale))
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r, type, q))
      if (!blob || blob.type !== type) break // encoder unsupported
      if (blob.size <= LIMIT) {
        const bytes = new Uint8Array(await blob.arrayBuffer())
        return { bytes, type, url: URL.createObjectURL(blob) }
      }
    }
  }
  throw new Error('This image is too detailed to fit in 64 KB. Try a simpler picture.')
}

function shrink(src: HTMLCanvasElement, side: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = c.height = side
  const ctx = c.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, 0, 0, side, side)
  return c
}

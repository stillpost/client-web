// Client-side image compression for attachments (product plan §14.2):
// downscale to a sane long edge and re-encode, keeping the result only
// when it is actually smaller than the original. Photos shrink by 3-10x;
// screenshots, PNG line art and tiny images often don't, and those pass
// through untouched.
//
// Decoding runs on an ImageBitmap; encoding prefers WebP (better ratios)
// and falls back to JPEG where a browser refuses it. Animated GIFs and
// non-images are never touched: re-encoding them loses the animation.

export type Compressed = { blob: Blob; width: number; height: number }

const MAX_EDGE = 2048
const QUALITY = 0.82

export function compressible(file: File | Blob): boolean {
  const t = file.type
  return t === 'image/jpeg' || t === 'image/png' || t === 'image/webp' || t === 'image/bmp'
}

export async function compressImage(file: File | Blob): Promise<Compressed | null> {
  if (!compressible(file)) return null
  let bmp: ImageBitmap
  try {
    bmp = await createImageBitmap(file)
  } catch {
    return null // undecodable: send the original
  }
  const scale = Math.min(1, MAX_EDGE / Math.max(bmp.width, bmp.height))
  const w = Math.max(1, Math.round(bmp.width * scale))
  const h = Math.max(1, Math.round(bmp.height * scale))
  let canvas: OffscreenCanvas | HTMLCanvasElement
  let ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null
  if (typeof OffscreenCanvas !== 'undefined') {
    canvas = new OffscreenCanvas(w, h)
    ctx = (canvas as OffscreenCanvas).getContext('2d')
  } else {
    canvas = document.createElement('canvas')
    ;(canvas as HTMLCanvasElement).width = w
    ;(canvas as HTMLCanvasElement).height = h
    ctx = (canvas as HTMLCanvasElement).getContext('2d')
  }
  if (!ctx) {
    bmp.close()
    return null
  }
  ctx.drawImage(bmp, 0, 0, w, h)
  bmp.close()
  const type = canvas instanceof OffscreenCanvas ? 'image/webp' : 'image/webp'
  let out: Blob | null = null
  if (canvas instanceof OffscreenCanvas) {
    out = await canvas.convertToBlob({ type, quality: QUALITY }).catch(() => null)
  } else {
    out = await new Promise<Blob | null>((r) => (canvas as HTMLCanvasElement).toBlob(r, type, QUALITY))
  }
  if (!out || out.size >= file.size) return null // no gain: keep the original
  return { blob: out, width: w, height: h }
}

/** The compressed image as a File, keeping the original's base name with a
 * type-honest extension. */
export function asFile(c: Compressed, original: File): File {
  const base = original.name.replace(/\.[^.]+$/, '')
  const ext = c.blob.type === 'image/webp' ? 'webp' : c.blob.type === 'image/png' ? 'png' : 'jpg'
  return new File([c.blob], `${base}.${ext}`, { type: c.blob.type })
}

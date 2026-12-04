import { renderSVG } from 'uqr'

/**
 * A QR code with the Stillpost mark riding the quiet centre. The mark
 * stays under ~20% of the code's area so level-M error correction still
 * reads it; a white rounded card behind it keeps the finder pattern
 * readable. Returns HTML for {@html}.
 */
export function qrWithMark(
  text: string,
  opts: { pixelSize?: number; border?: number; dark?: string; light?: string; mark?: number } = {},
): string {
  const { pixelSize = 5, border = 2, dark = '#12152a', light = '#ffffff', mark = 0.2 } = opts
  const svg = renderSVG(text, {
    pixelSize,
    border,
    whiteColor: light,
    blackColor: dark,
  })
  const pct = Math.round(mark * 100)
  const pad = Math.round(mark * 100 * 0.08)
  return `<div class="qr-wrap"><div class="qr-svg">${svg}</div><img class="qr-mark" src="/stillpost-mark.svg" alt="" style="width:${pct}%;padding:${pad}%" draggable="false" /></div>`
}

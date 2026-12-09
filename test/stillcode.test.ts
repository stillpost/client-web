// Draws Stillcodes with the web renderer, rasterises them like a camera
// would see them (rotated, mirrored, resized, with a paper-grey ground), and
// reads them back through the Rust core. Needs resvg and ImageMagick; skips
// when they are not installed. Run: bun test/stillcode.test.ts
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const have = (cmd: string) => {
  try {
    execFileSync(cmd, ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
if (!have('resvg') || !have('magick')) {
  console.log('stillcode: resvg/ImageMagick not installed, skipping the camera round trip')
  process.exit(0)
}

// Node's fetch cannot load file: URLs; the wasm loader needs the module bytes.
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: any, init?: any) => {
  const u = String(input)
  if (u.startsWith('file:')) return new Response(readFileSync(new URL(u)), { headers: { 'content-type': 'application/wasm' } })
  return realFetch(input, init)
}) as typeof fetch

const { addressCode, pairCode, codeForText, readStillcode } = await import('../src/lib/stillcode.ts')

const dir = mkdtempSync(join(tmpdir(), 'stillcode-'))
function frame(svg: string, opts: { rotate?: number; flop?: boolean; width: number }): { rgba: Uint8ClampedArray; w: number; h: number } {
  const svgPath = join(dir, 'c.svg')
  const png = join(dir, 'c.png')
  const out = join(dir, 'o.png')
  writeFileSync(svgPath, svg.replace('<svg ', '<svg style="background:#f2f0ea" '))
  execFileSync('resvg', ['--background', '#f2f0ea', '-w', String(opts.width), svgPath, png])
  const args = [png, '-background', '#d8d4ca']
  if (opts.flop) args.push('-flop')
  if (opts.rotate) args.push('-rotate', String(opts.rotate))
  args.push('-bordercolor', '#d8d4ca', '-border', '24', out)
  execFileSync('magick', args)
  const [w, h] = execFileSync('magick', ['identify', '-format', '%w %h', out]).toString().split(' ').map(Number)
  const gray = execFileSync('magick', [out, '-colorspace', 'Gray', '-depth', '8', 'gray:-'], { maxBuffer: 1 << 26 })
  const rgba = new Uint8ClampedArray(w * h * 4)
  for (let i = 0; i < w * h; i++) rgba.set([gray[i], gray[i], gray[i], 255], i * 4)
  return { rgba, w, h }
}

const style = { ring: '#232746', accent: '#2e8b7a', size: 400, waves: 'long' as const }
const address = 'kwee26@stillpost.dev'
const svg = await addressCode(address, style)

for (const [name, opts] of [
  ['upright', { width: 520 }],
  ['rotated 31deg', { width: 480, rotate: 31 }],
  ['rotated 200deg, smaller', { width: 340, rotate: 200 }],
  ['mirrored (front camera)', { width: 440, flop: true, rotate: 12 }],
] as const) {
  const f = frame(svg, opts)
  const got = await readStillcode(f.rgba, f.w, f.h)
  assert.equal(got, `stillpost://${address}`, name)
}

const pair = await pairCode('stillpost.dev', 'K7QM-92XD', style)
const f = frame(pair, { width: 460, rotate: -40 })
assert.equal(await readStillcode(f.rgba, f.w, f.h), 'stillpost://pair?host=stillpost.dev&code=K7QM-92XD', 'pairing code')

// every stillpost:// text a QR carries has a Stillcode twin, read back as the same text
const digits = '123456789012345678901234567890123456789012345678901234567890'
for (const text of [`stillpost:verify:${digits}`, `stillpost:verify:${'0'.repeat(59)}7`, 'stillpost://a@b.dev']) {
  const f2 = frame(await codeForText(text, style), { width: 440, rotate: 77 })
  assert.equal(await readStillcode(f2.rgba, f2.w, f2.h), text, text)
}
// Camera conditions: low contrast, glare, blur, over-sharpening, noise, and
// ink that differs from the paper in colour but not in brightness.
async function cam(ink: string, paper: string, width: number, post: string[]) {
  const sv = await addressCode(address, { ...style, ring: ink, accent: ink })
  const svgPath = join(dir, 'k.svg')
  const png = join(dir, 'k.png')
  const out = join(dir, 'k2.png')
  writeFileSync(svgPath, sv)
  execFileSync('resvg', ['--background', paper, '-w', String(width), svgPath, png])
  execFileSync('magick', [png, '-background', '#808080', '-bordercolor', '#808080', '-border', '40', ...post, out])
  const [w, h] = execFileSync('magick', ['identify', '-format', '%w %h', out]).toString().split(' ').map(Number)
  const rgba = new Uint8ClampedArray(execFileSync('magick', [out, '-depth', '8', 'rgba:-'], { maxBuffer: 1 << 27 }))
  return { rgba, w, h }
}
for (const [name, ink, paper, width, post] of [
  ['washed out (low contrast)', '#232746', '#f7f7f5', 360, ['+level', '70%,92%']],
  ['glare gradient', '#232746', '#f7f7f5', 380, ['(', '-size', '500x500', 'gradient:#000000-#707070', ')', '-compose', 'screen', '-composite']],
  ['blurred', '#232746', '#f7f7f5', 360, ['-blur', '0x3']],
  ['over-sharpened', '#232746', '#f7f7f5', 360, ['-blur', '0x2', '-unsharp', '0x4+3+0']],
  ['dim and noisy', '#232746', '#f7f7f5', 380, ['+level', '0%,45%', '-attenuate', '0.35', '+noise', 'Gaussian']],
  ['red ink on green, equal brightness', '#ff0000', '#008200', 360, []],
] as const) {
  const f = await cam(ink, paper, width, [...post])
  assert.equal(await readStillcode(f.rgba, f.w, f.h), `stillpost://${address}`, name)
}

// the real pairing link (a 32-character code) fits as a packed Stillcode
const pairText = 'stillpost://pair?host=stillpost.dev&code=M9DK-WYNM-PY2J-GDW8-K3XQ-75BC-DVCJ-BCGR'
const fp = frame(await codeForText(pairText, style), { width: 440, rotate: 31 })
assert.equal(await readStillcode(fp.rgba, fp.w, fp.h), pairText, 'packed pairing link')

// too long for a code: the caller falls back to the QR
await assert.rejects(codeForText('stillpost://' + 'x'.repeat(60) + '@very.long.example.org', style))

// a plain QR-free photo-ish frame reads as nothing
const blank = new Uint8ClampedArray(300 * 300 * 4).fill(180)
assert.equal(await readStillcode(blank, 300, 300), null, 'blank frame')

console.log('stillcode: addresses and pairing codes survive rotation, mirroring, scale and camera conditions (washed out, glare, blur, over-sharpening, noise, colour); blank frames read as nothing')

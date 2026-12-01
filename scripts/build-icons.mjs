// Render the original H artwork into every platform icon format.
// Usage: node scripts/build-icons.mjs
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import sharp from 'sharp'

const root = path.resolve(import.meta.dirname, '..')
const res = path.join(root, 'resources')
const trayDir = path.join(res, 'tray')

const iconSvg = await fs.readFile(path.join(res, 'icon.svg'))
const traySvg = await fs.readFile(path.join(trayDir, 'trayTemplate.svg'))

const render = (svg, size) =>
  sharp(svg, { density: 96 })
    .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png({ compressionLevel: 9 })
    .toBuffer()

// 1. Master PNG
await fs.writeFile(path.join(res, 'icon.png'), await render(iconSvg, 1024))

// 2. macOS .icns via iconutil
const iconset = path.join(res, 'icon.iconset')
await fs.rm(iconset, { recursive: true, force: true })
await fs.mkdir(iconset, { recursive: true })
const icoSetSizes = [
  ['icon_16x16.png', 16],
  ['icon_16x16@2x.png', 32],
  ['icon_32x32.png', 32],
  ['icon_32x32@2x.png', 64],
  ['icon_128x128.png', 128],
  ['icon_128x128@2x.png', 256],
  ['icon_256x256.png', 256],
  ['icon_256x256@2x.png', 512],
  ['icon_512x512.png', 512],
  ['icon_512x512@2x.png', 1024]
]
for (const [name, size] of icoSetSizes) {
  await fs.writeFile(path.join(iconset, name), await render(iconSvg, size))
}
if (process.platform === 'darwin') {
  execFileSync('iconutil', ['-c', 'icns', '-o', path.join(res, 'icon.icns'), iconset])
  console.log('[hts] icon.icns built')
}

// 3. Windows .ico (PNG-compressed entries, Vista+)
const icoEntries = []
for (const size of [16, 24, 32, 48, 64, 128, 256]) {
  icoEntries.push({ size, buf: await render(iconSvg, size) })
}
const header = Buffer.alloc(6)
header.writeUInt16LE(0, 0)
header.writeUInt16LE(1, 2) // ICONDIR: type 1 = icon
header.writeUInt16LE(icoEntries.length, 4)
const dir = Buffer.alloc(16 * icoEntries.length)
let offset = 6 + 16 * icoEntries.length
icoEntries.forEach((entry, i) => {
  const o = i * 16
  const dim = entry.size >= 256 ? 0 : entry.size
  dir.writeUInt8(dim, o)
  dir.writeUInt8(dim, o + 1)
  dir.writeUInt8(0, o + 2) // color count
  dir.writeUInt8(0, o + 3) // reserved
  dir.writeUInt16LE(1, o + 4) // planes
  dir.writeUInt16LE(32, o + 6) // bit count
  dir.writeUInt32LE(entry.buf.length, o + 8)
  dir.writeUInt32LE(offset, o + 12)
  offset += entry.buf.length
})
await fs.writeFile(
  path.join(res, 'icon.ico'),
  Buffer.concat([header, dir, ...icoEntries.map((e) => e.buf)])
)
console.log('[hts] icon.ico built')

// 4. Tray icons
await fs.writeFile(path.join(trayDir, 'trayTemplate.png'), await render(traySvg, 16))
await fs.writeFile(path.join(trayDir, 'trayTemplate@2x.png'), await render(traySvg, 32))
await fs.writeFile(path.join(trayDir, 'tray.png'), await render(iconSvg, 32))
await fs.writeFile(path.join(trayDir, 'tray@2x.png'), await render(iconSvg, 64))
console.log('[hts] tray icons built')
console.log(
  '[hts] assets:',
  ['icon.png', 'icon.icns', 'icon.ico']
    .filter((f) => existsSync(path.join(res, f)))
    .join(', ')
)

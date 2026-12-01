// Pre-bundle tesseract.js language data so Windows OCR works fully offline.
import fs from 'node:fs/promises'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const outDir = path.join(root, 'resources', 'tessdata')
const base = 'https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/main/'
// Tesseract language codes (these are NOT the translation language codes:
// ja -> jpn, ko -> kor, fr -> fra, de -> deu, es -> spa, ru -> rus).
// Add a code here and it is bundled into resources/tessdata and packaged
// automatically; expose the useful combinations in the settings dropdown.
const langs = ['eng', 'chi_sim', 'jpn', 'kor', 'fra', 'deu', 'spa', 'rus']

await fs.mkdir(outDir, { recursive: true })

for (const lang of langs) {
  const target = path.join(outDir, `${lang}.traineddata`)
  let stat = null
  try {
    stat = await fs.stat(target)
  } catch {
    /* not downloaded yet */
  }
  if (stat && stat.size > 100_000) {
    console.log(`[hts] ${lang}: already present (${(stat.size / 1024 / 1024).toFixed(1)} MB)`)
    continue
  }

  const url = `${base}${lang}.traineddata`
  console.log(`[hts] downloading ${url}`)
  const res = await fetch(url, { signal: AbortSignal.timeout(120_000) })
  if (!res.ok) throw new Error(`download failed: ${res.status} ${url}`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length < 100_000) throw new Error(`${lang} payload looks invalid (${buf.length} bytes)`)
  await fs.writeFile(target, buf)
  console.log(`[hts] ${lang}: ${(buf.length / 1024 / 1024).toFixed(1)} MB -> ${target}`)
}

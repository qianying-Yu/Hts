import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { promisify } from 'node:util'
import type { HtsConfig } from '@shared/types'
import { helperPath, tessdataPath } from './env'

const exec = promisify(execFile)

const log = (message: string): void => console.log(`[hts] ${message}`)

export interface OcrResult {
  text: string
  engine: string
  /**
   * Language the auto probe settled on. Reported back so translation can start
   * from a known language instead of detecting a second time.
   */
  detectedLang?: string
}

/** Every pack shipped by scripts/download-tessdata.mjs. */
const SHIPPED = ['eng', 'chi_sim', 'jpn', 'kor', 'fra', 'deu', 'spa', 'rus']

/**
 * Auto-detection probes. OCR runs on pixels, so there is no text to feed a
 * language detector before recognition — that is the chicken-and-egg problem.
 * Each probe recognises with one script's model and only wins if that script
 * actually dominates its output. Vision treats recognitionLanguages as a
 * PRIORITY list (Chinese first makes pure Japanese return nothing, Japanese
 * first misreads simplified Chinese), so these must be separate passes.
 */
const AUTO_GROUPS: Array<{
  lang: string
  vision: string[]
  tess: string
  script: RegExp
  min: number
}> = [
  { lang: 'ja', vision: ['ja-JP', 'en-US'], tess: 'jpn+eng', script: /[\u3040-\u30ff]/g, min: 0.1 },
  { lang: 'ko', vision: ['ko-KR', 'en-US'], tess: 'kor+eng', script: /[\uac00-\ud7af]/g, min: 0.1 },
  { lang: 'ru', vision: ['ru-RU', 'en-US'], tess: 'rus+eng', script: /[\u0400-\u04ff]/g, min: 0.18 },
  { lang: 'zh-CN', vision: ['zh-Hans', 'en-US'], tess: 'chi_sim+eng', script: /[\u4e00-\u9fff]/g, min: 0.12 }
]

/**
 * Latin scripts share an alphabet, so one priority list cannot separate them
 * and accented letters alone are weak evidence (a mis-applied model invents
 * accents). Score each candidate on function words (weight 3) plus
 * characteristic characters (weight 1); the highest non-zero score wins.
 */
const LATIN_GROUPS: Array<{
  lang: string
  tag: string
  tess: string
  words: RegExp
  chars: RegExp
}> = [
  {
    lang: 'fr',
    tag: 'fr-FR',
    tess: 'fra',
    words: /\b(le|la|les|des|une|est|et|pour|dans|avec|sur|pas|que|qui|vous|nous|ce|cette)\b/gi,
    chars: /[àâçéèêëîïôûùüÿœ]/gi
  },
  {
    lang: 'de',
    tag: 'de-DE',
    tess: 'deu',
    words: /\b(der|die|das|und|ist|nicht|ein|eine|mit|für|auf|von|den|dem|sich|auch|werden)\b/gi,
    chars: /[äöüß]/gi
  },
  {
    lang: 'es',
    tag: 'es-ES',
    tess: 'spa',
    words: /\b(el|la|los|las|una|es|y|para|con|por|que|en|del|como|más|pero)\b/gi,
    chars: /[ñ¿¡áéíóú]/gi
  },
  {
    lang: 'en',
    tag: 'en-US',
    tess: 'eng',
    words: /\b(the|and|is|are|was|were|of|to|in|for|with|that|this|it|you|have|not)\b/gi,
    chars: /$^/g
  }
]

function latinScore(text: string, group: (typeof LATIN_GROUPS)[number]): number {
  const words = (text.match(group.words) ?? []).length
  const chars = (text.match(group.chars) ?? []).length
  return words * 3 + chars
}

/**
 * Ordered Vision language tags for this capture. Vision reads the list in
 * priority order, so the language actually present in the image must come
 * first — otherwise pure Japanese is dropped and simplified Chinese is
 * misread as Japanese kanji. The capture overlay's source language is the
 * strongest hint; the tesseract language setting is the fallback.
 */
export function visionLanguages(config: HtsConfig): string[] {
  const fromTranslate: Record<string, string> = {
    ja: 'ja-JP',
    ko: 'ko-KR',
    fr: 'fr-FR',
    de: 'de-DE',
    es: 'es-ES',
    ru: 'ru-RU'
  }
  const fromTesseract: Record<string, string> = {
    jpn: 'ja-JP',
    kor: 'ko-KR',
    chi_sim: 'zh-Hans',
    chi_tra: 'zh-Hant',
    eng: 'en-US',
    fra: 'fr-FR',
    deu: 'de-DE',
    spa: 'es-ES',
    rus: 'ru-RU'
  }
  const ordered: string[] = []
  const push = (value?: string): void => {
    if (value && !ordered.includes(value)) ordered.push(value)
  }
  // Deliberately ignore en / zh-* / auto here: they are the defaults and must
  // not displace the Chinese-first baseline that accurate CJK OCR relies on.
  const source = config.translate?.sourceLang
  if (source) push(fromTranslate[source])
  for (const code of (config.ocr?.langs || 'chi_sim+eng').split('+')) {
    push(fromTesseract[code])
  }
  push('zh-Hans')
  push('en-US')
  return ordered
}

/**
 * Tesseract language codes for this capture. The overlay's source language
 * is prepended when it names a non-default language, so a Japanese capture
 * actually loads jpn.traineddata instead of silently running chi_sim+eng.
 */
export function ocrLanguages(config: HtsConfig): string[] {
  const explicit: Record<string, string> = {
    ja: 'jpn',
    ko: 'kor',
    fr: 'fra',
    de: 'deu',
    es: 'spa',
    ru: 'rus'
  }
  const ordered: string[] = []
  const source = config.translate?.sourceLang
  if (source && explicit[source]) ordered.push(explicit[source])
  for (const code of (config.ocr?.langs || 'chi_sim+eng').split('+')) {
    if (code && !ordered.includes(code)) ordered.push(code)
  }
  return ordered
}

/** Letters and digits only — punctuation must not dilute the script ratio. */
function letterCount(text: string): number {
  return (text.match(/[\p{L}\p{N}]/gu) ?? []).length
}

function scriptRatio(text: string, script: RegExp): number {
  const total = letterCount(text)
  if (!total) return 0
  return (text.match(script) ?? []).length / total
}

async function visionOcr(imagePath: string, languages: string[]): Promise<string> {
  const { stdout } = await exec(helperPath, ['ocr', imagePath, languages.join(',')], {
    timeout: 45_000,
    maxBuffer: 4 * 1024 * 1024
  })
  const parsed = JSON.parse(stdout.trim()) as { text?: string }
  return (parsed.text ?? '').trim()
}

async function tesseractOcr(imagePath: string, langs: string): Promise<string> {
  const { createWorker } = await import('tesseract.js')
  const worker = await createWorker(langs, 1, {
    langPath: tessdataPath,
    gzip: false,
    logger: () => {}
  })
  try {
    const result = await worker.recognize(imagePath)
    return String(result?.data?.text ?? '').trim()
  } finally {
    await worker.terminate()
  }
}

/**
 * Probe every script group in parallel (separate helper processes, so the cost
 * is the slowest probe rather than the sum) and keep the clearest winner.
 */
async function autoVision(imagePath: string): Promise<{ text: string; lang?: string } | null> {
  // Distinctive scripts first (one parallel batch, ~0.9s). Running all eight
  // probes at once makes them fight over CPU and is slower, not faster.
  const probes = await Promise.all(
    AUTO_GROUPS.map(async (group) => {
      try {
        const text = await visionOcr(imagePath, group.vision)
        return { group, text, ratio: text ? scriptRatio(text, group.script) : 0 }
      } catch (error) {
        log(`ocr: auto probe ${group.lang} failed — ${(error as Error).message}`)
        return { group, text: '', ratio: 0 }
      }
    })
  )

  let best: { text: string; lang: string; ratio: number } | null = null
  for (const probe of probes) {
    if (!probe.text) continue
    log(`ocr: auto probe ${probe.group.lang} ${probe.ratio.toFixed(2)} · ${probe.text.length}c`)
    if (probe.ratio >= probe.group.min && (!best || probe.ratio > best.ratio)) {
      best = { text: probe.text, lang: probe.group.lang, ratio: probe.ratio }
    }
  }
  if (best) return { text: best.text, lang: best.lang }

  // Nothing with a distinctive script: the Latin family needs scoring rather
  // than a priority list, because Vision would otherwise apply the first model
  // to every Latin language.
  const latin = await Promise.all(
    LATIN_GROUPS.map(async (group) => {
      try {
        const text = await visionOcr(imagePath, [group.tag, 'en-US'])
        return { group, text, score: text ? latinScore(text, group) : 0 }
      } catch {
        return { group, text: '', score: 0 }
      }
    })
  )

  let latinBest: { text: string; lang: string; score: number } | null = null
  for (const item of latin) {
    if (!item.text) continue
    log(`ocr: auto probe ${item.group.lang} score ${item.score} · ${item.text.length}c`)
    if (item.score > 0 && (!latinBest || item.score > latinBest.score)) {
      latinBest = { text: item.text, lang: item.group.lang, score: item.score }
    }
  }
  if (latinBest) return { text: latinBest.text, lang: latinBest.lang }

  const baseline =
    latin.find((item) => item.group.lang === 'en')?.text ||
    (await visionOcr(imagePath, ['zh-Hans', 'en-US']).catch(() => ''))
  return baseline ? { text: baseline } : null
}

/** tesseract cannot run these in parallel cheaply (each probe reloads models). */
async function autoTesseract(imagePath: string): Promise<{ text: string; lang?: string } | null> {
  const has = (langs: string): boolean =>
    langs.split('+').every((code) => fs.existsSync(`${tessdataPath}/${code}.traineddata`))

  let best: { text: string; lang: string; ratio: number } | null = null
  for (const group of AUTO_GROUPS) {
    if (!has(group.tess)) continue
    try {
      const text = await tesseractOcr(imagePath, group.tess)
      if (!text) continue
      const ratio = scriptRatio(text, group.script)
      log(`ocr: auto probe ${group.lang} ${ratio.toFixed(2)} · ${text.length}c (tesseract)`)
      if (ratio >= group.min && (!best || ratio > best.ratio)) {
        best = { text, lang: group.lang, ratio }
      }
    } catch (error) {
      log(`ocr: auto probe ${group.lang} failed — ${(error as Error).message}`)
    }
  }
  if (best) return { text: best.text, lang: best.lang }

  const latin = LATIN_GROUPS.filter((group) =>
    fs.existsSync(`${tessdataPath}/${group.tess}.traineddata`)
  )
  if (latin.length) {
    const text = await tesseractOcr(imagePath, latin.map((group) => group.tess).join('+'))
    if (text) {
      const ranked = latin
        .map((group) => ({ group, score: latinScore(text, group) }))
        .sort((a, b) => b.score - a.score)
      return { text, lang: ranked[0].score > 0 ? ranked[0].group.lang : undefined }
    }
  }
  return null
}

/**
 * macOS prefers the system Vision framework (offline, fast, accurate Chinese).
 * Windows / fallback uses tesseract.js with bundled traineddata.
 *
 * When the source language is "auto" the recogniser probes each script instead
 * of silently running the Chinese/English baseline, and reports what it found
 * so the translation channel does not have to guess again.
 */
export async function recognize(imagePath: string, config: HtsConfig): Promise<OcrResult> {
  const mode = config.ocr.engine
  const canUseVision =
    process.platform === 'darwin' && mode !== 'tesseract' && fs.existsSync(helperPath)
  const auto = !config.translate?.sourceLang || config.translate.sourceLang === 'auto'

  if (canUseVision) {
    const started = Date.now()
    try {
      if (auto) {
        const hit = await autoVision(imagePath)
        if (hit?.text) {
          log(`ocr: Vision auto → ${hit.lang ?? 'latin'} in ${Date.now() - started}ms`)
          return { text: hit.text, engine: 'Vision', detectedLang: hit.lang }
        }
        log('ocr: Vision auto found nothing')
        if (mode === 'vision') throw new Error('未识别到文字，请尝试框选更清晰的区域')
      } else {
        const languages = visionLanguages(config)
        log(`ocr: Vision languages ${languages.join(',')}`)
        const text = await visionOcr(imagePath, languages)
        if (text) {
          log(`ocr: Vision ${text.length} chars in ${Date.now() - started}ms`)
          return { text, engine: 'Vision' }
        }
        log('ocr: Vision returned nothing')
        if (mode === 'vision') {
          throw new Error('Vision OCR 失败，请检查原生组件或切换为 tesseract')
        }
      }
    } catch (error) {
      if (mode === 'vision') throw error
      console.warn('[hts] Vision OCR failed, falling back:', error)
    }
  }

  if (auto) {
    const available = SHIPPED.filter((code) =>
      fs.existsSync(`${tessdataPath}/${code}.traineddata`)
    )
    if (!available.length) {
      throw new Error('缺少 OCR 语言包，请运行 npm run ocr:tessdata 下载')
    }
    const hit = await autoTesseract(imagePath)
    if (hit?.text) {
      log(`ocr: tesseract auto → ${hit.lang ?? 'latin'}`)
      return { text: hit.text, engine: 'tesseract.js', detectedLang: hit.lang }
    }
    throw new Error('未识别到文字，请尝试框选更清晰的区域')
  }

  // Check every language this capture needs, not just the English baseline —
  // otherwise choosing 日语 silently falls back to garbage output.
  const langs = ocrLanguages(config)
  const missing = langs.filter(
    (lang) => !fs.existsSync(`${tessdataPath}/${lang}.traineddata`)
  )
  if (missing.length) {
    throw new Error(
      `缺少 OCR 语言包：${missing.join('、')}。请运行 npm run ocr:tessdata 下载（ja=jpn、ko=kor、fr=fra、de=deu、es=spa、ru=rus）`
    )
  }
  const started = Date.now()
  const text = await tesseractOcr(imagePath, langs.join('+'))
  log(`ocr: tesseract ${text.length} chars in ${Date.now() - started}ms`)
  if (!text) throw new Error('未识别到文字，请尝试框选更清晰的区域')
  return { text, engine: 'tesseract.js' }
}

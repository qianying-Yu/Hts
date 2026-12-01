import { clipboard, Notification } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import type { HtsConfig, ResultPayload, ShortcutAction } from '@shared/types'
import { startCapture, writeImageToClipboard } from './capture'
import { getConfig, setConfig } from './config'
import { recognize } from './ocr'
import { getLastResult, showPanel, showResult, updateResult } from './result'
import { getSelectedText } from './selection'
import { toggleSettings } from './settings'
import { createTimer, type Timer } from './timing'
import { translateText } from './translate'

const newId = (): string => crypto.randomUUID()
const log = (message: string): void => console.log(`[hts] ${message}`)

/** Language pair override used by the panel and by the capture overlay. */
export interface LangPair {
  sourceLang?: string
  targetLang?: string
}

function notify(title: string, body: string): void {
  if (Notification.isSupported()) {
    new Notification({ title: `Hts · ${title}`, body, silent: true }).show()
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Failures are always visible: a notification plus the translation panel. */
function fail(title: string, detail: string, hint?: string): void {
  log(`fail ${title}: ${detail}${hint ? ` | hint: ${hint}` : ''}`)
  notify(title, detail)
  showResult({
    id: newId(),
    kind: 'selection',
    sourceText: '',
    error: hint ? `${title}：${detail}\n${hint}` : `${title}：${detail}`,
    loading: false
  })
}

const screenHint =
  'macOS 需要在「系统设置 → 隐私与安全性 → 屏幕录制」里勾选 Hts（或开发模式下的 Electron），勾选后必须重启应用才生效。'

/**
 * One translation runner for every surface: selection, capture OCR and the
 * editable panel all funnel through here. A monotonic token drops stale
 * phase/result pushes when a new translation starts before the previous one
 * has finished (e.g. the user edits the source and hits Enter again).
 */
let currentRun = 0

function configWithPair(config: HtsConfig, pair?: LangPair): HtsConfig {
  if (!pair) return config
  const translate = { ...config.translate }
  if (pair.sourceLang) translate.sourceLang = pair.sourceLang
  if (pair.targetLang) translate.targetLang = pair.targetLang
  return { ...config, translate }
}

async function runTranslation(text: string, config: HtsConfig): Promise<void> {
  const token = ++currentRun
  try {
    const result = await translateText(text, config, {
      onPhase: (phase) => {
        if (token === currentRun) updateResult({ phase })
      }
    })
    if (token !== currentRun) return
    updateResult({
      translated: result.text,
      provider: result.provider,
      from: result.from,
      to: result.to,
      loading: false,
      phase: undefined
    })
  } catch (error) {
    if (token !== currentRun) return
    updateResult({ loading: false, error: message(error), phase: undefined })
  }
}

async function translateInto(payload: ResultPayload, timer?: Timer): Promise<void> {
  showResult({ ...payload, loading: true, phase: '翻译中…', error: undefined })
  // Synchronous handoff only. If the window still has to boot, that happens in
  // parallel with the network request, so the two overlap rather than add up
  // (result.ts logs the real boot time as `window: renderer ready in ...`).
  timer?.mark('show')
  const pair: LangPair = {
    sourceLang: payload.sourceLang,
    targetLang: payload.targetLang
  }
  await runTranslation(payload.sourceText, configWithPair(getConfig(), pair))
  timer?.mark('translate')
  timer?.finish(
    `kind=${payload.kind} chars=${payload.sourceText.length} provider=${getLastResult()?.provider ?? '-'}`
  )
}

/**
 * Translate the panel's current (possibly edited) source text. The edited
 * text is written back into the payload so a later retry uses the same
 * version. This is the single entry point for manual input, editing a
 * selection / OCR result, or changing the language pair.
 */
export async function translateCurrent(text: string, pair?: LangPair): Promise<void> {
  const input = text.trim()
  if (!input) return
  const timer = createTimer('manual')
  if (!getLastResult()) {
    showResult({ id: newId(), kind: 'manual', sourceText: input }, { keepalive: true })
  }
  updateResult({
    sourceText: input,
    translated: undefined,
    error: undefined,
    loading: true,
    phase: '翻译中…'
  })
  await runTranslation(input, configWithPair(getConfig(), pair))
  timer.mark('translate')
  timer.finish(`chars=${input.length} provider=${getLastResult()?.provider ?? '-'}`)
}

/**
 * Region flow: freeze the screen behind a mask, let the user drag a rectangle,
 * OCR it, then translate. Shared by the screenshot shortcut and by the
 * selection shortcut when nothing is selected.
 */
async function runRegionTranslate(config: HtsConfig): Promise<void> {
  let capture
  try {
    log('capture: requesting overlay')
    capture = await startCapture()
  } catch (error) {
    fail('截图失败', message(error), screenHint)
    return
  }
  if (!capture) {
    log('capture: cancelled or region too small')
    return
  }
  log(`capture: got region → ${capture.path}`)

  // The language pair picked on the overlay wins for this run, and is remembered
  // so the next capture / panel opens with the same selection.
  const translateConfig = { ...config.translate }
  if (capture.sourceLang) translateConfig.sourceLang = capture.sourceLang
  if (capture.targetLang) translateConfig.targetLang = capture.targetLang
  const pairChanged =
    translateConfig.sourceLang !== config.translate.sourceLang ||
    translateConfig.targetLang !== config.translate.targetLang
  if (pairChanged) {
    log(`capture: language pair ${translateConfig.sourceLang} → ${translateConfig.targetLang}`)
    void setConfig({ translate: translateConfig }).catch(() => {})
  }
  let runConfig: HtsConfig = pairChanged ? { ...config, translate: translateConfig } : config
  const pair: LangPair = {
    sourceLang: translateConfig.sourceLang,
    targetLang: translateConfig.targetLang
  }

  showResult({
    id: newId(),
    kind: 'screenshot',
    sourceText: '',
    loading: true,
    phase: '识别文字中…',
    imagePath: capture.path,
    ...pair
  })
  let text = ''
  try {
    const ocr = await recognize(capture.path, runConfig)
    text = ocr.text
    log(`ocr: ${ocr.engine} → ${text.length} chars`)
    // "Auto" asked the recogniser to find the script; reuse that answer for
    // translation instead of letting the provider guess a second time.
    if (ocr.detectedLang && runConfig.translate.sourceLang === 'auto') {
      runConfig = {
        ...runConfig,
        translate: { ...runConfig.translate, sourceLang: ocr.detectedLang }
      }
      log(`ocr: auto-detected ${ocr.detectedLang}, translating from it`)
    }
    updateResult({ sourceText: text, engine: ocr.engine, phase: '翻译中…' })
  } catch (error) {
    log(`ocr: failed — ${message(error)}`)
    updateResult({ loading: false, error: message(error), phase: undefined })
    void fs.unlink(capture.path).catch(() => {})
    return
  }
  void fs.unlink(capture.path).catch(() => {})
  await runTranslation(text, runConfig)
}

export async function triggerAction(action: ShortcutAction): Promise<void> {
  const config = getConfig()
  log(`action start: ${action}`)

  switch (action) {
    case 'selection': {
      // The timer separates "reading the selection" from "opening the window"
      // from "the network". Without it a 2s translation looks like one number.
      const timer = createTimer('selection')
      let text = ''
      try {
        text = await getSelectedText()
      } catch (error) {
        log(`selection read failed: ${message(error)} — falling back to region capture`)
      }
      timer.mark('select')
      if (!text) {
        // No selection to work with: the user still wants a result, so drop
        // straight into the drag-a-region flow instead of nagging them.
        log('selection: nothing selected, entering region capture')
        timer.finish('kind=capture-fallback')
        await runRegionTranslate(config)
        return
      }
      log(`selection got ${text.length} chars: ${text.slice(0, 40)}`)
      // A selection is real Unicode text, not OCR output — Japanese kana and
      // kanji arrive intact. The shipped default is now `auto`, so the chosen
      // channel detects the language instead of being forced into sl=en.
      await translateInto(
        {
          id: newId(),
          kind: 'selection',
          sourceText: text,
          sourceLang: config.translate.sourceLang,
          targetLang: config.translate.targetLang
        },
        timer
      )
      return
    }

    case 'screenshot': {
      await runRegionTranslate(config)
      return
    }

    case 'ocr': {
      let capture
      try {
        capture = await startCapture()
      } catch (error) {
        fail('截图失败', message(error), screenHint)
        return
      }
      if (!capture) {
        log('ocr cancelled')
        return
      }
      try {
        // Respect the language picked in the overlay here too: previously only
        // the screenshot-translate path passed it through, so Alt+O silently
        // ran the global setting (and could not auto-detect).
        const ocrConfig: HtsConfig = capture.sourceLang
          ? { ...config, translate: { ...config.translate, sourceLang: capture.sourceLang } }
          : config
        const ocr = await recognize(capture.path, ocrConfig)
        await clipboard.writeText(ocr.text)
        showResult({
          id: newId(),
          kind: 'ocr',
          sourceText: ocr.text,
          engine: ocr.engine,
          loading: false,
          phase: '文字已复制到剪贴板'
        })
      } catch (error) {
        showResult({
          id: newId(),
          kind: 'ocr',
          sourceText: '',
          error: message(error),
          loading: false
        })
      } finally {
        void fs.unlink(capture.path).catch(() => {})
      }
      return
    }

    case 'capture': {
      let capture
      try {
        capture = await startCapture()
      } catch (error) {
        fail('截图失败', message(error), screenHint)
        return
      }
      if (!capture) {
        log('capture cancelled')
        return
      }
      await writeImageToClipboard(capture.image)
      void fs.unlink(capture.path).catch(() => {})
      log('capture done: image copied')
      notify('截图复制', '图片已复制到剪贴板')
      return
    }

    case 'manual':
      log('action manual: opening translation panel')
      showPanel()
      return

    case 'panel':
      log('action panel: toggling settings window')
      toggleSettings()
      return
  }
}

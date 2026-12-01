import { clipboard, type ClipboardItem } from 'electron'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { promisify } from 'node:util'
import { helperPath } from './env'

const exec = promisify(execFile)
const PROBE = '\u0000__HTS_SELECTION_PROBE__\u0000'
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * How long we are willing to wait for the simulated Cmd+C to land in the
 * clipboard. The copy itself is usually done in <40ms, so a fixed sleep wastes
 * ~150ms on every single selection. Poll instead and leave as soon as the
 * probe disappears.
 */
const COPY_POLL_INTERVAL_MS = 20
const COPY_POLL_TIMEOUT_MS = 400

async function waitForClipboardChange(): Promise<string> {
  const deadline = Date.now() + COPY_POLL_TIMEOUT_MS
  for (;;) {
    const current = await clipboard.readText()
    if (current && current !== PROBE) return current
    if (Date.now() >= deadline) return ''
    await delay(COPY_POLL_INTERVAL_MS)
  }
}

async function runHelper(args: string[]): Promise<string> {
  // Short timeout: the selection path now doubles as the entry to region
  // capture, so a hung helper must not block the overlay from appearing.
  const { stdout } = await exec(helperPath, args, { timeout: 2_500 })
  return stdout.trim()
}

/** macOS: read the focused element's selected text directly, no clipboard side effects. */
async function readViaAccessibility(): Promise<string> {
  if (process.platform !== 'darwin' || !fs.existsSync(helperPath)) return ''
  try {
    const parsed = JSON.parse(await runHelper(['ax-text'])) as { text?: string }
    return (parsed.text ?? '').trim()
  } catch {
    return ''
  }
}

async function pressCopy(): Promise<void> {
  if (process.platform === 'darwin' && fs.existsSync(helperPath)) {
    await runHelper(['copy'])
    return
  }
  if (process.platform === 'win32') {
    await exec(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait("^c")'
      ],
      { timeout: 8_000 }
    )
    return
  }
  await exec('xdotool', ['key', 'ctrl+c'], { timeout: 8_000 })
}

/**
 * Get the current selection.
 * 1. macOS Accessibility API (preferred, clipboard untouched)
 * 2. Clipboard probe + simulated Cmd/Ctrl+C (universal fallback)
 *
 * Electron 45 uses the W3C-style async clipboard API, so all reads/writes
 * are awaited and the original clipboard items are restored atomically.
 */
export async function getSelectedText(): Promise<string> {
  const direct = await readViaAccessibility()
  if (direct) return direct

  let previousText = ''
  let previousItems: ClipboardItem[] = []
  try {
    previousText = await clipboard.readText()
    previousItems = await clipboard.read()
  } catch {
    /* clipboard may be empty or unavailable */
  }

  await clipboard.writeText(PROBE)
  try {
    await pressCopy()
    const captured = await waitForClipboardChange()
    // Sentinel still present => no selection was copied.
    if (!captured) return ''
    return captured.trim()
  } finally {
    if (previousItems.length) {
      try {
        await clipboard.write(previousItems)
      } catch {
        await clipboard.writeText(previousText)
      }
    } else {
      await clipboard.writeText(previousText)
    }
  }
}

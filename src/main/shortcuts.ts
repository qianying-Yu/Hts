import { globalShortcut } from 'electron'
import {
  SHORTCUT_ACTIONS,
  type ShortcutAction,
  type ShortcutStatus
} from '@shared/types'
import { getConfig, onConfigChange } from './config'

export type { ShortcutStatus }

let dispatch: (action: ShortcutAction) => void = () => {}
/** True while the settings shortcut recorder is capturing a new combination. */
let suspended = false
let lastStatus: ShortcutStatus[] = []

const log = (message: string): void => console.log(`[hts] ${message}`)

export function initShortcuts(handler: (action: ShortcutAction) => void): ShortcutStatus[] {
  dispatch = handler
  const status = applyShortcuts()
  onConfigChange(() => applyShortcuts())
  return status
}

export function getShortcutStatus(): ShortcutStatus[] {
  return lastStatus
}

export function applyShortcuts(): ShortcutStatus[] {
  suspended = false
  globalShortcut.unregisterAll()
  const shortcuts = getConfig().shortcuts
  const status: ShortcutStatus[] = []

  for (const action of SHORTCUT_ACTIONS) {
    const accelerator = shortcuts[action]
    if (!accelerator) {
      status.push({ action, accelerator: '', ok: false, reason: '未设置' })
      continue
    }
    // A duplicate inside our own config cannot be registered twice.
    if (status.some((s) => s.ok && s.accelerator === accelerator)) {
      status.push({ action, accelerator, ok: false, reason: '与其他功能重复' })
      continue
    }
    try {
      const ok = globalShortcut.register(accelerator, () => {
        log(`shortcut fired: ${action} (${accelerator})`)
        try {
          dispatch(action)
        } catch (error) {
          log(`shortcut handler threw for ${action}: ${(error as Error).message}`)
        }
      })
      status.push({
        action,
        accelerator,
        ok,
        reason: ok ? undefined : '已被其他应用占用'
      })
    } catch (error) {
      status.push({
        action,
        accelerator,
        ok: false,
        reason: `无效的按键组合：${(error as Error).message}`
      })
    }
  }

  lastStatus = status
  for (const item of status) {
    log(
      `shortcut ${item.ok ? 'OK  ' : 'FAIL'} ${item.action.padEnd(10)} ${item.accelerator || '(空)'}${
        item.reason ? ` — ${item.reason}` : ''
      }`
    )
  }
  return status
}

/**
 * Try a candidate accelerator against OTHER applications only.
 * Temporarily release Hts's own registrations so re-binding to the old
 * combination is not reported as a false conflict.
 */
export function checkShortcut(accelerator: string): { ok: boolean; reason?: string } {
  if (!accelerator) return { ok: false, reason: '未设置' }
  const wasSuspended = suspended
  globalShortcut.unregisterAll()
  let ok = false
  let reason: string | undefined
  try {
    ok = globalShortcut.register(accelerator, () => {})
    if (ok) globalShortcut.unregister(accelerator)
    else reason = '已被其他应用占用或组合无效'
  } catch (error) {
    reason = (error as Error).message
  }
  // Do not re-arm global shortcuts while the recorder is still capturing.
  if (!wasSuspended) applyShortcuts()
  return { ok, reason }
}

export function releaseShortcuts(): void {
  suspended = true
  globalShortcut.unregisterAll()
  log('shortcuts released')
}

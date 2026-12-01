import { systemPreferences } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { PermissionState } from '@shared/types'
import { helperPath, tessdataPath } from './env'

export function getPermissions(): PermissionState {
  const isMac = process.platform === 'darwin'
  let accessibility = true
  let screenRecording = 'not-required'

  if (isMac) {
    try {
      accessibility = systemPreferences.isTrustedAccessibilityClient(false)
    } catch {
      accessibility = false
    }
    try {
      screenRecording = systemPreferences.getMediaAccessStatus('screen')
    } catch {
      screenRecording = 'unknown'
    }
  }

  return {
    platform: process.platform,
    accessibility,
    screenRecording,
    nativeHelper: fs.existsSync(helperPath),
    // Mirrors scripts/download-tessdata.mjs. Report "ready" only when the
    // full shipped set is present, so a missing language pack is visible.
    tessdata: ['eng', 'chi_sim', 'jpn', 'kor', 'fra', 'deu', 'spa', 'rus'].every((lang) =>
      fs.existsSync(path.join(tessdataPath, `${lang}.traineddata`))
    )
  }
}

/** macOS only: opens the system Accessibility prompt, then re-checks. */
export function requestAccessibility(): boolean {
  if (process.platform !== 'darwin') return true
  try {
    return systemPreferences.isTrustedAccessibilityClient(true)
  } catch {
    return false
  }
}

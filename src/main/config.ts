import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  DEFAULT_CONFIG,
  SHORTCUT_ACTIONS,
  SHORTCUT_META,
  type HtsConfig
} from '@shared/types'

let cache: HtsConfig = structuredClone(DEFAULT_CONFIG)
let configFile = ''
const listeners = new Set<(config: HtsConfig) => void>()

/** One-shot migration ids, persisted in config.json so they never re-fire. */
let appliedMigrations: string[] = []
const MIGRATE_SOURCE_LANG_AUTO = 'default-source-lang-auto'
const MIGRATE_PROVIDER_CLEANUP = 'provider-cleanup-remove-youdao-deepl'
const MIGRATE_SELFHOST_LICENSE = 'selfhost-single-license-key-v1'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Deep merge so newly added config keys always get their defaults. */
function merge<T>(base: T, patch: unknown): T {
  if (!isPlainObject(patch)) return base
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) }
  for (const [key, value] of Object.entries(patch)) {
    const current = out[key]
    out[key] = isPlainObject(current) && isPlainObject(value)
      ? merge(current, value)
      : value
  }
  return out as T
}

function clone(value: HtsConfig): HtsConfig {
  return structuredClone(value)
}

/** Persist the config together with its migration markers. */
async function persist(config: HtsConfig): Promise<void> {
  // setConfig / resetConfig may be called before loadConfig in tests or during
  // an early startup path; resolve the path lazily instead of writing to ''.
  if (!configFile) configFile = path.join(app.getPath('userData'), 'config.json')
  await fs.mkdir(path.dirname(configFile), { recursive: true })
  await fs.writeFile(
    configFile,
    JSON.stringify({ ...config, migrations: appliedMigrations }, null, 2),
    'utf-8'
  )
}

/**
 * The shipped defaults used to be `CommandOrControl+Alt+<key>`; they are now
 * plain `Alt+<key>`. An existing config.json would otherwise keep overriding
 * the new defaults forever. Only values that still equal the OLD default are
 * rewritten — anything the user deliberately recorded stays untouched, even
 * if they chose the old prefix again on purpose.
 */
function migrateShortcutDefaults(config: HtsConfig): { config: HtsConfig; changed: boolean } {
  const shortcuts = { ...config.shortcuts }
  let changed = false
  for (const action of SHORTCUT_ACTIONS) {
    const legacy = `CommandOrControl+${SHORTCUT_META[action].accelerator}`
    if (shortcuts[action] === legacy) {
      shortcuts[action] = SHORTCUT_META[action].accelerator
      changed = true
    }
  }
  return { config: changed ? { ...config, shortcuts } : config, changed }
}

/**
 * The shipped default source language used to be `en` (English -> Chinese),
 * which forced OCR and selection translations into the wrong language. The
 * default is now `auto`. Only a config that still holds the OLD default is
 * rewritten: a deliberately chosen `ja`, `fr`, ... stays untouched. The
 * marker makes this strictly one-shot, so choosing English later is never
 * silently undone on the next launch.
 */
function migrateSourceLangDefault(config: HtsConfig): { config: HtsConfig; changed: boolean } {
  if (config.translate.sourceLang !== 'en') return { config, changed: false }
  return {
    config: { ...config, translate: { ...config.translate, sourceLang: 'auto' } },
    changed: true
  }
}

/**
 * 有道智云 / DeepL 两个通道已移除。An old config.json can still hold either
 * as the active provider (which would now throw "未知的翻译服务") plus their
 * now-unused credential objects. Fall back to the keyless channel and strip
 * the dead keys. One-shot marker keeps any later deliberate choice intact.
 */
function migrateRemovedProviders(config: HtsConfig): { config: HtsConfig; changed: boolean } {
  const translate = config.translate as HtsConfig['translate'] & Record<string, unknown>
  let changed = false
  // Cast through unknown: these values no longer exist in ProviderId, but an
  // old config.json on disk can still hold them.
  const storedProvider = translate.provider as unknown
  if (storedProvider === 'youdao' || storedProvider === 'deepl') {
    translate.provider = 'google'
    changed = true
  }
  for (const dead of ['youdao', 'deepl']) {
    if (dead in translate) {
      delete translate[dead]
      changed = true
    }
  }
  // A fresh selfhost block is supplied by merge(); guard against a partial
  // config that predates it entirely.
  if (!translate.selfhost) {
    translate.selfhost = clone(DEFAULT_CONFIG).translate.selfhost
    changed = true
  }
  return { config, changed }
}

/**
 * The self-host channel used to ask for Base URL / access token / model. It is
 * now ONE license key that already carries the relay origin. Old values cannot
 * be converted (the new relay mints its own keys), so drop them exactly once
 * and have the user paste a fresh key. The marker protects a key entered later.
 */
function migrateSelfhostLicense(config: HtsConfig): { config: HtsConfig; changed: boolean } {
  const translate = config.translate as HtsConfig['translate'] & Record<string, unknown>
  const stored = translate.selfhost as unknown
  if (!isPlainObject(stored)) return { config, changed: false }
  if (!['baseURL', 'apiKey', 'model'].some((key) => key in stored)) {
    return { config, changed: false }
  }
  translate.selfhost = { licenseKey: '' }
  return { config, changed: true }
}

export async function loadConfig(): Promise<HtsConfig> {
  configFile = path.join(app.getPath('userData'), 'config.json')
  let stored: Record<string, unknown> | null = null
  try {
    stored = JSON.parse(await fs.readFile(configFile, 'utf-8')) as Record<string, unknown>
  } catch {
    stored = null
  }

  appliedMigrations = Array.isArray(stored?.migrations)
    ? ((stored?.migrations as unknown[]) ?? []).filter(
        (item): item is string => typeof item === 'string'
      )
    : []

  let config: HtsConfig
  if (stored) {
    const patch = { ...stored }
    delete patch.migrations
    config = merge(clone(DEFAULT_CONFIG), patch)
  } else {
    // A fresh install already ships the current defaults; no file write.
    config = clone(DEFAULT_CONFIG)
    appliedMigrations = [
      MIGRATE_SOURCE_LANG_AUTO,
      MIGRATE_PROVIDER_CLEANUP,
      MIGRATE_SELFHOST_LICENSE
    ]
  }

  const shortcut = migrateShortcutDefaults(config)
  config = shortcut.config
  let dirty = shortcut.changed

  if (!appliedMigrations.includes(MIGRATE_SOURCE_LANG_AUTO)) {
    const lang = migrateSourceLangDefault(config)
    config = lang.config
    appliedMigrations.push(MIGRATE_SOURCE_LANG_AUTO)
    // Always persist the marker, even when the value itself did not change.
    dirty = true
    if (lang.changed) console.log('[hts] config: source language default migrated en -> auto')
  }

  if (!appliedMigrations.includes(MIGRATE_PROVIDER_CLEANUP)) {
    const cleanup = migrateRemovedProviders(config)
    config = cleanup.config
    appliedMigrations.push(MIGRATE_PROVIDER_CLEANUP)
    dirty = true // persist the marker even when nothing else changed
    if (cleanup.changed) console.log('[hts] config: removed youdao/deepl provider settings')
  }

  if (!appliedMigrations.includes(MIGRATE_SELFHOST_LICENSE)) {
    const license = migrateSelfhostLicense(config)
    config = license.config
    appliedMigrations.push(MIGRATE_SELFHOST_LICENSE)
    dirty = true // persist the marker even when nothing else changed
    if (license.changed) console.log('[hts] config: self-host settings migrated to a single license key')
  }

  // A stable installation id is required for one-time key activation. It is
  // generated once and never derived from the license key, so re-pasting the
  // same key on the same machine stays valid.
  if (!config.translate.deviceId) {
    config = {
      ...config,
      translate: { ...config.translate, deviceId: randomUUID() }
    }
    dirty = true
  }

  cache = config
  if (dirty) {
    await persist(cache).catch((error) =>
      console.warn('[hts] config: migration not saved:', error)
    )
    if (shortcut.changed) console.log('[hts] config: shortcut defaults migrated to Alt+<key>')
  }
  return cache
}

export function getConfig(): HtsConfig {
  return cache
}

export async function setConfig(patch: Partial<HtsConfig>): Promise<HtsConfig> {
  cache = merge(cache, patch)
  await persist(cache)
  for (const listener of listeners) listener(cache)
  return cache
}

export async function resetConfig(): Promise<HtsConfig> {
  cache = clone(DEFAULT_CONFIG)
  await persist(cache)
  for (const listener of listeners) listener(cache)
  return cache
}

export function onConfigChange(listener: (config: HtsConfig) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

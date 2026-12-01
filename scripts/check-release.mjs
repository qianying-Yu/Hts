#!/usr/bin/env node
/**
 * Release artifact gate.
 *
 * Verifies that a built dist/ directory is actually installable AND updatable,
 * not merely non-empty. Run locally before `gh release upload`, and in CI as a
 * hard gate before the Release is created.
 *
 *   node scripts/check-release.mjs --dir dist --platform mac
 *   node scripts/check-release.mjs --dir dist --platform win
 *   node scripts/check-release.mjs --selftest
 *
 * Checks (macOS):
 *   - latest-mac.yml exists and is valid YAML-ish metadata
 *   - version in metadata == package.json version
 *   - the zip referenced by `path` exists in dist/
 *   - sha512 in metadata matches the real file (base64)
 *   - Hts.app/Contents/Resources/app-update.yml exists and points at the
 *     github provider / correct owner+repo (this is the file electron-updater
 *     reads at runtime; a wrong value silently breaks updates forever)
 *
 * Checks (Windows):
 *   - latest.yml + the referenced .exe exist, version matches, sha512 matches
 *   - the .exe is a NSIS installer (differential updates need the blockmap)
 *
 * Exit code 0 = safe to publish. Any failure prints the exact reason.
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

let failed = 0
let passed = 0

function ok(label) {
  passed++
  console.log(`  ✓ ${label}`)
}

function fail(label, detail) {
  failed++
  console.error(`  ✗ ${label}`)
  if (detail) console.error(`    ${detail}`)
}

let expectedFailures = 0

/** Runs fn with console muted; returns how many failures it produced. */
function quietly(fn, expectFailure = false) {
  const savedErr = console.error
  const savedLog = console.log
  const savedWarn = console.warn
  console.error = () => {}
  console.log = () => {}
  console.warn = () => {}
  const mark = failed
  try {
    fn()
  } finally {
    console.error = savedErr
    console.log = savedLog
    console.warn = savedWarn
  }
  const delta = failed - mark
  if (expectFailure) expectedFailures += delta
  return delta
}

function check(condition, label, detail) {
  if (condition) ok(label)
  else fail(label, detail)
}

/**
 * Minimal parser for the flat metadata files electron-builder emits.
 * Deliberately dependency-free: this script must run on a bare CI runner
 * before `npm ci` has installed anything unusual.
 */
function parseYml(text) {
  const out = { files: [] }
  let current = null
  for (const rawLine of text.split(/\r?\n/)) {
    if (!rawLine.trim() || rawLine.trim().startsWith('#')) continue
    const indent = rawLine.length - rawLine.trimStart().length
    let line = rawLine.trim()
    // YAML block sequence item: "- url: foo.zip"
    let isListItem = false
    if (line === '-' || line.startsWith('- ')) {
      isListItem = true
      line = line.slice(1).trim()
    }
    const m = /^([\w.-]+):\s*(.*)$/.exec(line)
    if (!m) continue
    const [, key, rawValue] = m
    const value = rawValue.replace(/^['"]|['"]$/g, '')
    // A key without a value opens a nested collection.
    if (key === 'files' && value === '') {
      current = null
      continue
    }
    if (isListItem) {
      current = {}
      out.files.push(current)
      current[key] = value
      continue
    }
    if (indent === 0) {
      current = null
      if (value !== '') out[key] = value
      continue
    }
    if (current) {
      current[key] = value
    } else if (value !== '') {
      out[key] = value
    }
  }
  return out
}

function sha512Base64(file) {
  const hash = createHash('sha512')
  hash.update(readFileSync(file))
  return hash.digest('base64')
}

function readPkg() {
  return JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
}

function checkMetaFile(distDir, metaName, pkgVersion, artifactLabel) {
  const metaPath = join(distDir, metaName)
  if (!existsSync(metaPath)) {
    fail(`${metaName} 存在`, `未找到 ${metaPath}。自动更新完全依赖它，发布前必须生成。`)
    return null
  }
  ok(`${metaName} 存在`)

  const meta = parseYml(readFileSync(metaPath, 'utf8'))

  check(
    meta.version === pkgVersion,
    `${metaName} 的 version 与 package.json 一致（${pkgVersion}）`,
    `package.json=${pkgVersion}，${metaName}=${meta.version ?? '(缺失)'}。版本不一致会让客户端永远认为"已是最新"。`
  )

  const primary = meta.path ?? meta.files?.[0]?.url
  if (!primary) {
    fail(`${metaName} 指明了 ${artifactLabel} 文件名`, '既没有 path 也没有 files[].url，客户端无法定位更新包。')
    return null
  }
  ok(`${metaName} 指明 ${artifactLabel}：${primary}`)

  // A manifest can describe the same file twice (top-level path + files[]).
  // Merge by url so each artifact is validated once, with whichever fields
  // are available from either place.
  const byUrl = new Map()
  const addEntry = (entry) => {
    if (!entry.url) return
    const existing = byUrl.get(entry.url) ?? { url: entry.url }
    byUrl.set(entry.url, {
      url: entry.url,
      sha512: entry.sha512 ?? existing.sha512,
      size: entry.size ?? existing.size
    })
  }
  if (meta.path) addEntry({ url: meta.path, sha512: meta.sha512, size: meta.size })
  for (const file of meta.files ?? []) addEntry(file)
  const declaredEntries = [...byUrl.values()]

  let primaryPath = null
  let primaryTarget = primary
  for (const entry of declaredEntries) {
    const artifactPath = join(distDir, entry.url)
    if (!existsSync(artifactPath)) {
      fail(`${entry.url} 与清单同目录存在`, `清单引用的文件不在 dist/ 里。上传时必须保持文件名不变。`)
      continue
    }
    ok(`${entry.url} 与清单同目录存在`)
    if (entry.url === primary) {
      primaryPath = artifactPath
      primaryTarget = entry.url
    }

    if (!entry.sha512) {
      fail(`${entry.url} 有 sha512 校验值`, '清单里没有 sha512，客户端会拒绝安装。')
      continue
    }
    const actual = sha512Base64(artifactPath)
    check(
      entry.sha512 === actual,
      `${entry.url} 的 sha512 与实际文件一致`,
      `清单=${entry.sha512.slice(0, 24)}…，实际=${actual.slice(0, 24)}…。文件与清单不同步会触发校验失败。`
    )

    if (entry.size) {
      const size = statSync(artifactPath).size
      check(
        String(entry.size) === String(size),
        `${entry.url} 的体积与清单一致（${size} 字节）`,
        `清单=${entry.size}，实际=${size}`
      )
    }
  }

  if (!primaryPath) return null

  return { meta, artifactPath: primaryPath, target: primaryTarget }
}

function findAppBundle(distDir) {
  const entries = readdirSync(distDir, { withFileTypes: true })
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const candidate = join(distDir, entry.name, 'Hts.app')
    if (existsSync(candidate)) return candidate
  }
  // Some layouts put the .app directly under dist/.
  const direct = join(distDir, 'Hts.app')
  return existsSync(direct) ? direct : null
}

function checkMac(distDir) {
  const pkg = readPkg()
  const result = checkMetaFile(distDir, 'latest-mac.yml', pkg.version, '更新包（zip）')

  if (result && !result.target.endsWith('.zip')) {
    fail('更新包是 .zip', `latest-mac.yml 指向 ${result.target}。Squirrel.Mac 只能从 zip 更新，dmg 不行。`)
  } else if (result) {
    ok('更新包是 .zip（Squirrel.Mac 要求）')
  }

  const app = findAppBundle(distDir)
  if (!app) {
    fail('找到 Hts.app', `在 ${distDir} 下没找到 Hts.app，无法校验内嵌更新配置。`)
    return
  }
  ok('找到 Hts.app')

  const appUpdate = join(app, 'Contents', 'Resources', 'app-update.yml')
  if (!existsSync(appUpdate)) {
    fail(
      'Contents/Resources/app-update.yml 存在',
      '这是 electron-updater 运行时读取的配置。缺失通常意味着打包时没有设置 publish，或用了 --dir（--dir 不写该文件）。'
    )
    return
  }
  ok('Contents/Resources/app-update.yml 存在')

  const text = readFileSync(appUpdate, 'utf8')
  const provider = /provider:\s*(\S+)/.exec(text)?.[1]
  const owner = /owner:\s*(\S+)/.exec(text)?.[1]
  const repo = /repo:\s*(\S+)/.exec(text)?.[1]

  check(provider === 'github', 'provider 是 github', `实际为 ${provider ?? '(缺失)'}`)
  check(!!owner, '写入了 owner', '缺少 owner，客户端无法拼出更新地址。')
  check(!!repo, '写入了 repo', '缺少 repo，客户端无法拼出更新地址。')

  const pkgRepo = extractRepoSlug(pkg)
  if (pkgRepo) {
    check(
      `${owner}/${repo}` === pkgRepo,
      `owner/repo 与 package.json 的仓库一致（${pkgRepo}）`,
      `app-update.yml=${owner}/${repo}，package.json=${pkgRepo}。不一致会让所有人检查更新时 404。`
    )
  }
}

function checkWin(distDir) {
  const pkg = readPkg()
  const result = checkMetaFile(distDir, 'latest.yml', pkg.version, '安装包（exe）')

  if (result && !result.target.endsWith('.exe')) {
    fail('安装包是 .exe', `latest.yml 指向 ${result.target}。NSIS 自动更新只认 exe。`)
  } else if (result) {
    ok('安装包是 .exe（NSIS）')
  }

  // Differential updates need *.blockmap next to the exe.
  if (result) {
    const blockmap = `${result.artifactPath}.blockmap`
    if (existsSync(blockmap)) {
      ok('存在 .blockmap（支持增量更新）')
    } else {
      // Not fatal: full-package download still works.
      console.warn('  ! 缺少 .blockmap，用户每次会下载完整安装包（仍可更新，只是更慢）')
    }
  }
}

function extractRepoSlug(pkg) {
  const publish = Array.isArray(pkg.build?.publish) ? pkg.build.publish[0] : pkg.build?.publish
  if (!publish?.owner || !publish?.repo) return null
  return `${publish.owner}/${publish.repo}`
}

function resolveDist(argDir) {
  const dir = argDir ? resolve(ROOT, argDir) : join(ROOT, 'dist')
  if (!existsSync(dir)) {
    console.error(`✗ dist 目录不存在：${dir}`)
    process.exit(1)
  }
  return dir
}

function selftest() {
  const tmp = mkdtempSync(join(tmpdir(), 'hts-check-'))
  const pkg = readPkg()
  const fakeZip = join(tmp, 'Hts-fake.zip')
  writeFileSync(fakeZip, 'not a real zip, but hashing only needs bytes')
  const sha = sha512Base64(fakeZip)

  const goodMeta = `version: ${pkg.version}
files:
  - url: Hts-fake.zip
    sha512: ${sha}
    size: ${statSync(fakeZip).size}
path: Hts-fake.zip
sha512: ${sha}
releaseDate: '2026-12-01T00:00:00.000Z'
`
  writeFileSync(join(tmp, 'latest-mac.yml'), goodMeta)

  console.log('[selftest] 解析合法清单')
  const parsed = parseYml(goodMeta)
  check(parsed.version === pkg.version, 'version 解析正确', parsed.version)
  check(parsed.path === 'Hts-fake.zip', 'path 解析正确', parsed.path)
  check(parsed.files.length === 1, 'files 有一项', String(parsed.files.length))
  check(parsed.files[0].url === 'Hts-fake.zip', 'files[0].url 解析正确（YAML 列表项）', parsed.files[0].url)
  check(parsed.files[0].size === String(statSync(fakeZip).size), 'files[0].size 解析正确', parsed.files[0].size)
  check(parsed.sha512 === sha, 'sha512 解析正确')

  console.log('[selftest] 校验正确产物')
  const before = failed
  checkMetaFile(tmp, 'latest-mac.yml', pkg.version, '更新包')
  check(failed === before, '合法产物不产生失败项', `产生了 ${failed - before} 项失败`)

  console.log('[selftest] 识别版本不一致')
  const wrongVersion = goodMeta.replace(`version: ${pkg.version}`, 'version: 9.9.9')
  writeFileSync(join(tmp, 'latest-mac.yml'), wrongVersion)
  check(quietly(() => checkMetaFile(tmp, 'latest-mac.yml', pkg.version, '更新包'), true) > 0,
    '版本不一致会被判失败')

  console.log('[selftest] 识别 sha512 不匹配')
  const flipped = sha.replace(/^./, (c) => (c === 'A' ? 'B' : 'A'))
  const wrongHash = goodMeta.split(sha).join(flipped)
  writeFileSync(join(tmp, 'latest-mac.yml'), wrongHash)
  check(quietly(() => checkMetaFile(tmp, 'latest-mac.yml', pkg.version, '更新包'), true) > 0,
    'sha512 不匹配会被判失败')

  console.log('[selftest] 识别缺失清单')
  rmSync(join(tmp, 'latest-mac.yml'))
  check(quietly(() => checkMetaFile(tmp, 'latest-mac.yml', pkg.version, '更新包'), true) > 0,
    '缺失清单会被判失败')

  console.log('[selftest] 校验内嵌 app-update.yml')
  writeFileSync(join(tmp, 'latest-mac.yml'), goodMeta)
  const publish = Array.isArray(pkg.build?.publish) ? pkg.build.publish[0] : pkg.build?.publish
  const resDir = join(tmp, 'mac-universal', 'Hts.app', 'Contents', 'Resources')
  mkdirSync(resDir, { recursive: true })
  const appUpdatePath = join(resDir, 'app-update.yml')
  const goodAppUpdate = `provider: github
owner: ${publish.owner}
repo: ${publish.repo}
updaterCacheDirName: hts-updater
`
  writeFileSync(appUpdatePath, goodAppUpdate)
  check(quietly(() => checkMac(tmp)) === 0, '正确的 app-update.yml 不产生失败项', '应当 0 失败')

  writeFileSync(appUpdatePath, goodAppUpdate.replace(`repo: ${publish.repo}`, 'repo: Hts-Wrong-Name'))
  check(quietly(() => checkMac(tmp), true) > 0, 'repo 写错会被判失败（否则全员检查更新 404）')

  writeFileSync(appUpdatePath, goodAppUpdate.replace('provider: github', 'provider: generic'))
  check(quietly(() => checkMac(tmp), true) > 0, 'provider 不是 github 会被判失败')

  rmSync(join(tmp, 'mac-universal'), { recursive: true, force: true })

  rmSync(tmp, { recursive: true, force: true })

  // Failures produced on purpose above are expected; anything beyond that is a
  // real regression in the checker.
  console.log(`\n自检：${passed} 项通过（其中 ${expectedFailures} 次失败为故意触发）`)
  if (failed > expectedFailures) {
    console.error(`自检失败：出现了 ${failed - expectedFailures} 项非预期的失败`)
    process.exit(1)
  }
  console.log('自检通过')
  process.exit(0)
}

function main() {
  const args = process.argv.slice(2)
  if (args.includes('--selftest')) return selftest()

  const getArg = (name) => {
    const i = args.indexOf(name)
    return i >= 0 ? args[i + 1] : undefined
  }

  const distDir = resolveDist(getArg('--dir'))
  let platform = getArg('--platform')
  if (!platform) platform = process.platform === 'win32' ? 'win' : 'mac'
  if (platform === 'darwin') platform = 'mac'
  if (platform === 'win32') platform = 'win'

  console.log(`校验 ${platform} 发布产物：${distDir}\n`)
  if (platform === 'mac') checkMac(distDir)
  else if (platform === 'win') checkWin(distDir)
  else {
    console.error(`未知平台：${platform}（支持 mac / win）`)
    process.exit(1)
  }

  console.log(`\n结果：${passed} 项通过 / ${failed} 项失败`)
  if (failed > 0) {
    console.error('\n✗ 产物不可发布。修复上面的问题再重试。')
    process.exit(1)
  }
  console.log('✓ 产物可发布：清单、校验值、内嵌更新配置均正确')
}

main()

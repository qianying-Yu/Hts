import fs from 'node:fs'

/**
 * Print the CHANGELOG section for one version, for use as GitHub Release notes.
 *
 *   node scripts/extract-changelog.mjs 0.1.0
 *
 * Matches `## [0.1.0] - 2026-12-01`, `## 0.1.0`, and `## [v0.1.0]`.
 * Exits non-zero when the section is missing or empty.
 */
const version = (process.argv[2] || '').trim()
if (!version) {
  console.error('用法：node scripts/extract-changelog.mjs <version>')
  process.exit(2)
}

const file = 'CHANGELOG.md'
if (!fs.existsSync(file)) {
  console.error(`找不到 ${file}`)
  process.exit(1)
}

const lines = fs.readFileSync(file, 'utf-8').split(/\r?\n/)
const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const heading = new RegExp(`^##\\s*(?:\\[)?v?${escaped}(?:\\])?(?:\\s|$)`)
const start = lines.findIndex(line => heading.test(line))
if (start < 0) {
  console.error(`CHANGELOG.md 里没有 ${version} 的条目（需要形如 "## [${version}] - YYYY-MM-DD"）`)
  process.exit(1)
}

const next = lines.findIndex((line, index) => index > start && /^##\s/.test(line))
const body = lines.slice(start + 1, next < 0 ? lines.length : next).join('\n').trim()
if (!body) {
  console.error(`CHANGELOG.md 里 ${version} 的条目是空的`)
  process.exit(1)
}

process.stdout.write(`${body}\n`)

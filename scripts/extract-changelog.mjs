import fs from 'node:fs'

/**
 * Print the CHANGELOG section for one version, for use as GitHub Release notes.
 *
 *   node scripts/extract-changelog.mjs 0.1.0
 *
 * Matches `## [0.1.0] - 2026-12-01`, `## 0.1.0`, `## [v0.1.0]` alike.
 * Exits non-zero when the section is missing, so CI fails instead of
 * shipping an empty release page.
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

const text = fs.readFileSync(file, 'utf-8')
const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const pattern = new RegExp(
  `^##\\s*(?:\\[)?v?${escaped}(?:\\])?[^\\n]*\\n([\\s\\S]*?)(?=^##\\s|\\s*$)`,
  'm'
)
const match = text.match(pattern)
if (!match) {
  console.error(`CHANGELOG.md 里没有 ${version} 的条目（需要形如 "## [${version}] - YYYY-MM-DD"）`)
  process.exit(1)
}

const body = match[1].trim()
if (!body) {
  console.error(`CHANGELOG.md 里 ${version} 的条目是空的`)
  process.exit(1)
}

process.stdout.write(`${body}\n`)

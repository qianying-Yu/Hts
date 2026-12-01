'use strict'

/**
 * electron-builder afterSign hook: notarize the macOS app when credentials are
 * available, and skip cleanly when they are not.
 *
 * Why a hook instead of `mac.notarize: true`:
 *   - `notarize: true` hard-fails the build when APPLE_* is missing, which
 *     would break every local `npm run dist:mac` for contributors without an
 *     Apple Developer account.
 *   - A hook lets unsigned builds still produce installable artifacts, while a
 *     release build with secrets gets full notarization + stapling.
 *
 * Credentials (any one set):
 *   APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID
 *   or APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER (App Store Connect key)
 *
 * Stapling matters for distribution: a stapled .app passes Gatekeeper even when
 * the machine is offline at first launch.
 */

const { execFileSync, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

function hasAppleIdCreds() {
  return Boolean(
    process.env.APPLE_ID &&
      process.env.APPLE_APP_SPECIFIC_PASSWORD &&
      process.env.APPLE_TEAM_ID
  )
}

function hasApiKeyCreds() {
  return Boolean(
    process.env.APPLE_API_KEY &&
      process.env.APPLE_API_KEY_ID &&
      process.env.APPLE_API_ISSUER
  )
}

function isSigned(appPath) {
  const out = spawnSync('codesign', ['-dv', '--verbose=2', appPath], {
    encoding: 'utf-8'
  })
  // codesign writes details to stderr; exit 0 means a signature exists.
  if (out.status !== 0) return false
  const text = `${out.stderr || ''}${out.stdout || ''}`
  // An ad-hoc signature ("Signature=adhoc") is not accepted by the notary.
  return !/Signature=adhoc/i.test(text)
}

exports.default = async function notarize(context) {
  if (process.platform !== 'darwin') return
  if (process.env.HTS_SKIP_NOTARIZE === '1') {
    console.log('[hts] notarize: skipped (HTS_SKIP_NOTARIZE=1)')
    return
  }
  if (!hasAppleIdCreds() && !hasApiKeyCreds()) {
    console.log(
      '[hts] notarize: skipped — no APPLE_ID / APPLE_API_KEY credentials.\n' +
        '        Build is unsigned, so macOS will not auto-install updates;\n' +
        '        users can still download new versions from Releases.'
    )
    return
  }

  const appName = `${context.packager.appInfo.productFilename}.app`
  const appPath = path.join(context.appOutDir, appName)
  if (!fs.existsSync(appPath)) {
    console.warn(`[hts] notarize: app not found at ${appPath}, skipping`)
    return
  }
  if (!isSigned(appPath)) {
    console.warn(
      '[hts] notarize: app is unsigned or ad-hoc signed; skipping notarization.\n' +
        '        Set CSC_LINK / CSC_KEY_PASSWORD (Developer ID Application) to enable it.'
    )
    return
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hts-notarize-'))
  const zipPath = path.join(tmpDir, `${appName}.zip`)
  try {
    console.log(`[hts] notarize: packaging ${appName}`)
    execFileSync('ditto', ['-c', '-k', '--keepParent', appPath, zipPath], {
      stdio: 'inherit'
    })

    const args = ['notarytool', 'submit', zipPath, '--wait', '--output-format', 'json']
    if (hasApiKeyCreds()) {
      args.push(
        '--key', process.env.APPLE_API_KEY,
        '--key-id', process.env.APPLE_API_KEY_ID,
        '--issuer', process.env.APPLE_API_ISSUER
      )
    } else {
      args.push(
        '--apple-id', process.env.APPLE_ID,
        '--password', process.env.APPLE_APP_SPECIFIC_PASSWORD,
        '--team-id', process.env.APPLE_TEAM_ID
      )
    }

    console.log('[hts] notarize: submitting (this can take a few minutes)')
    const result = spawnSync('xcrun', args, { encoding: 'utf-8' })
    if (result.status !== 0) {
      throw new Error(
        `notarytool failed (${result.status})\n${result.stdout || ''}\n${result.stderr || ''}`
      )
    }
    console.log('[hts] notarize: accepted, stapling')
    execFileSync('xcrun', ['stapler', 'staple', appPath], { stdio: 'inherit' })
    execFileSync('xcrun', ['stapler', 'validate', appPath], { stdio: 'inherit' })
    console.log('[hts] notarize: done')
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

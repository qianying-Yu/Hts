'use strict'

/**
 * electron-builder `afterPack` hook: give an unsigned macOS bundle a real
 * (ad-hoc) code signature.
 *
 * Why this exists
 * ---------------
 * Without a Developer ID certificate, electron-builder skips codesign
 * entirely. The shipped .app then only carries the linker-signed ad-hoc
 * signature on its main Mach-O. `codesign -dv --verbose=4` reports:
 *
 *   Identifier=Electron
 *   Info.plist=not bound
 *   Sealed Resources=none
 *   code object is not signed at all
 *
 * macOS TCC attaches Screen Recording / Accessibility grants to a *code
 * identity*. With no bound Info.plist and no sealed resources there is no
 * stable identity, so ticking "Hts" in System Settings appears to work but
 * the running process is still denied — screenshots fail with an error that
 * Electron reports without a message ("屏幕捕获失败：undefined").
 *
 * What it does
 * ------------
 * Runs `codesign --force --deep --sign -` on the packed .app, which binds
 * Info.plist, seals resources and produces a designated requirement. TCC can
 * then remember the grant. Costs nothing, works on CI and locally.
 *
 * What it does NOT solve
 * ----------------------
 * An ad-hoc designated requirement is a cdhash, so *every rebuild* changes
 * the identity and invalidates existing grants. A Developer ID certificate
 * ($99/yr) is the only way for grants to survive across versions; when one
 * is present this hook detects it and leaves the real signature untouched.
 */

const { execFileSync, spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

function inspect(appPath) {
  const out = spawnSync('codesign', ['-dv', '--verbose=4', appPath], {
    encoding: 'utf-8'
  })
  const text = `${out.stderr || ''}${out.stdout || ''}`
  return {
    signed: out.status === 0,
    unsigned: /code object is not signed at all/i.test(text),
    adhoc: /Signature=adhoc/i.test(text),
    team: /TeamIdentifier=(?!not set)\S+/i.test(text),
    sealed: /Sealed Resources version=/i.test(text),
    identifier: (/^\s*Identifier=(.+)$/m.exec(text) || [])[1]?.trim(),
    text
  }
}

function bundleId(appPath) {
  const plist = path.join(appPath, 'Contents', 'Info.plist')
  return execFileSync(
    '/usr/libexec/PlistBuddy',
    ['-c', 'Print :CFBundleIdentifier', plist],
    { encoding: 'utf-8' }
  ).trim()
}

exports.default = async function adHocSign(context) {
  if (process.platform !== 'darwin' || context.electronPlatformName !== 'darwin') {
    console.log('[hts] adhoc-sign: skipped (not a macOS build)')
    return
  }

  const dir = context.appOutDir
  const outDirName = path.basename(dir)

  // Universal builds run afterPack once for each temporary architecture slice,
  // then merge those bundles. Signing either slice here creates different
  // CodeResources files and prevents the universal merge. The hook runs again
  // on the merged app, which is the bundle that must receive the signature.
  if (/(?:x64|arm64)-temp$/.test(outDirName)) {
    console.log('[hts] adhoc-sign: skipping temporary universal input slice')
    return
  }

  // electron-builder flips Electron fuses AFTER afterPack and immediately
  // before signing ("the fuses MUST be flipped right before signing", see
  // platformPackager.js). Flipping a fuse rewrites the Electron binary and
  // would invalidate the signature made here. This project does not set
  // build.electronFuses; fail loudly if someone adds it later instead of
  // silently shipping a bundle whose TCC identity is broken again.
  const fuses = context.packager?.config?.electronFuses
  if (fuses != null) {
    throw new Error(
      'build.electronFuses is configured: electron-builder rewrites the Electron ' +
        'binary after afterPack, which invalidates this hook\'s ad-hoc signature. ' +
        'Re-run codesign after the fuses step (or use a custom mac.sign flow).'
    )
  }

  const entry = fs.readdirSync(dir).find((name) => name.endsWith('.app'))
  if (!entry) {
    console.warn(`[hts] adhoc-sign: no .app in ${dir}, skipped`)
    return
  }
  const appPath = path.join(dir, entry)
  const before = inspect(appPath)

  // A real Developer ID signature (or a MAS build) must be preserved; the
  // notarize afterSign hook depends on it.
  if (before.signed && before.team && !before.adhoc) {
    console.log(`[hts] adhoc-sign: keeping existing signature (${before.identifier})`)
    return
  }

  const id = bundleId(appPath)
  console.log(
    `[hts] adhoc-sign: signing ${entry} as ${id} ` +
      `(before: ${before.unsigned ? 'unsigned' : 'adhoc/linker-signed'}, ` +
      `sealed=${before.sealed})`
  )

  const res = spawnSync(
    'codesign',
    ['--force', '--deep', '--sign', '-', '--identifier', id, appPath],
    { encoding: 'utf-8' }
  )
  if (res.status !== 0) {
    throw new Error(
      `ad-hoc codesign failed (${res.status})\n${res.stdout || ''}\n${res.stderr || ''}`
    )
  }

  const after = inspect(appPath)
  if (!after.signed || !after.sealed || after.identifier !== id) {
    throw new Error(
      'ad-hoc codesign did not produce a usable bundle signature.\n' +
        `identifier=${after.identifier} sealed=${after.sealed}\n${after.text}`
    )
  }
  console.log(
    `[hts] adhoc-sign: ok — Identifier=${after.identifier}, ` +
      'Info.plist bound, resources sealed (TCC can now attach grants)'
  )
}

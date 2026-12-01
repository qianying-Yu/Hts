/**
 * 跨平台开发启动器：`npm run dev` 在任何终端里都能直接跑。
 *
 * WorkBuddy / VSCode 等 Electron 宿主的集成终端会注入 ELECTRON_RUN_AS_NODE=1，
 * 让 Electron 退化为纯 Node（app undefined，窗口起不来，只剩 Vite 5173）；
 * 同时这类终端的沙箱会阻止 Chromium 自带 sandbox 启动。
 * 这里自动清理并兼容，用户无需再手写 `env -u ELECTRON_RUN_AS_NODE`。
 */
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
const cli = path.join(
  path.dirname(require.resolve('electron-vite/package.json')),
  'bin',
  'electron-vite.js'
)

const env = { ...process.env }
const embeddedTerminal = 'ELECTRON_RUN_AS_NODE' in env
delete env.ELECTRON_RUN_AS_NODE
if (embeddedTerminal) env.ELECTRON_DISABLE_SANDBOX = '1'

const child = spawn(process.execPath, [cli, 'dev', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env
})

child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)))
child.on('error', (error) => {
  console.error('[hts] 启动失败：', error.message)
  process.exit(1)
})

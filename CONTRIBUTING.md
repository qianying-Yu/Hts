# 参与开发

欢迎提 Issue 和 PR。Hts 是一个个人发起的开源项目，目标是保持**代码可读、改动可验证、不锁定供应商**。

## 环境要求

| 项 | 要求 |
|---|---|
| Node.js | 22+（测试脚本使用 `--experimental-strip-types`） |
| 包管理器 | npm（仓库内提供 `package-lock.json`） |
| macOS | Xcode Command Line Tools（需要 `swiftc` 编译 Vision helper） |
| Windows | 无需额外原生工具链，OCR 走 tesseract.js |

## 本地跑起来

```bash
git clone https://github.com/qianying-Yu/Hts.git
cd Hts
npm install

# 首次准备资源：OCR 语言包 + 平台图标 + macOS Vision helper
npm run assets

npm run dev            # 开发模式（会自动清理 ELECTRON_RUN_AS_NODE）
npm run build          # 双端 typecheck + electron-vite 构建
npm run test:translate # 翻译链路回归（本地 mock server，不消耗真实额度）
npm run test:updater   # 更新状态机回归（纯函数，不联网）
npm run test:release   # 发布门禁脚本自检（不需要打包产物）
npm run check:release  # 打包后校验 dist/ 能否真正被陌生人安装并更新
npm run dist:mac       # 打 macOS 安装包（含 check:release）
npm run dist:win       # 打 Windows 安装包（含 check:release）
```

发布流程见 [docs/Hts发布与更新维护指南.md](docs/Hts发布与更新维护指南.md)：改 `package.json` 版本 + 补 `CHANGELOG.md` → 打 `v*` 标签 → CI 自动构建并原子发布。

`npm run assets` 会做三件事：从 `resources/icon.svg` / `resources/tray/trayTemplate.svg` 生成 `icon.png`、`.icns`、`.ico` 与托盘图标；下载 8 个 OCR 语言包到 `resources/tessdata/`（约 18 MB）；在 macOS 上用 `swiftc` 编译 `resources/ocr/hts-helper`。这些二进制产物**不入库**，只提交 SVG 源文件与构建脚本，所以 clone 后必须执行一次。

## 目录结构

```
src/
  shared/     共享类型、默认配置、密钥协议（main / renderer 都可读）
  main/       Electron 主进程：取词、截图、OCR、翻译、窗口、快捷键、配置迁移
  preload/    contextBridge 暴露的最小 API
  renderer/   React 页面：设置页 / 统一翻译面板 / 截图框 + app.css
resources/    图标、tray、OCR 源码与语料（语料需自行下载）
server/       ⚠️ 已废弃的上一版中继，仅作存档，不要基于它开发
scripts/      构建、下载、测试脚本
docs/         产品文档
```

## 几条必须遵守的约定

1. **配置迁移要加 marker**。用户的 `config.json` 会永久覆盖 `DEFAULT_CONFIG`，任何默认值变更都必须在 `src/main/config.ts` 里写一次性迁移，并把标记存入 `migrations` 数组，避免下次启动把用户手动改的值又改回去。
2. **提交键统一是纯 `Enter`**，`Shift+Enter` 换行。必须排除 `isComposing` / `keyCode === 229`（输入法选词）、修饰键，以及焦点在 `select` / `button` 上的情况。React 合成事件要用 `event.nativeEvent.isComposing`。
3. **主题通过 `<html data-theme>` 驱动**，不要只改 `nativeTheme.themeSource`（那只影响原生控件）。新增颜色一律走 `app.css` 的 CSS 变量，深浅各写一套。
4. **失败必须可见**。任何用户动作失败都要同时打日志、发通知、并在翻译面板显示原因和解决步骤，不能只 `console.error`。
5. **不要提交密钥、`.env`、`config.json`、OCR 语料、编译产物**。`.env.example` 可以提交，但只能用占位值。
6. **下拉箭头画在包裹层**，不要画在 `<select>` 的 `background-image` 上——Chromium 会把这张背景图复用到每个 `<option>`，点开后满屏箭头。统一用 `src/renderer/src/select.tsx`。
7. **入场动效不用 `animation + fill-mode: both`**，改用 `@starting-style` + `transition`，否则禁用 GPU 的环境里会停在 `opacity: 0` 导致白屏。
8. **版本号只从 `app.getVersion()` 读**，不要在界面里硬编码 `v0.1.x`；发版时改 `package.json` 并在 `CHANGELOG.md` 加同版本条目，否则 CI 会拒绝发布。
9. **证书、`.p12`、App 专用密码只放 GitHub Secrets**，仓库里只保留 `scripts/notarize.cjs` 这种读取环境变量的逻辑。

## 提交前检查

```bash
npm run typecheck && npm run test:translate && npm run test:updater && npm run test:release && npm run build
git status --short   # 确认没有 .env / *.traineddata / *.p12 / out / dist 被加进来
```

改了打包配置、`build.publish`、`artifactName` 或 `electron-updater` 相关代码时，
额外跑一次 `npm run dist:mac`（或 `dist:win`）：它会执行 `check:release`，
在本地就拦住「能打包但用户收不到更新」这类静默故障。

PR 请说明：改动动机、影响的功能入口（哪个快捷键 / 哪个 Tab）、验证方式。涉及主进程窗口行为或翻译兜底逻辑的改动，建议附上离屏或 mock server 的验证结果。

## 报告问题

Issue 里尽量带上：系统版本、Hts 版本、复现用的快捷键、终端 `[hts]` 开头的日志、以及当时选的翻译通道。日志不会包含你的 API Key 和译文正文。

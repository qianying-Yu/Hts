<div align="center">
  <img src="resources/icon.svg" width="96" alt="Hts logo" />
  <h1>Hts</h1>
  <p>跨平台的划词翻译 / 截图 OCR 翻译工具 —— 一个统一的翻译框，六个快捷键。</p>
</div>

![License](https://img.shields.io/badge/license-MIT-blue.svg)
![Release](https://img.shields.io/github/v/release/qianying-Yu/Hts?label=release)
![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-555.svg)
![Electron](https://img.shields.io/badge/Electron-45-2f6f9f.svg)
![Node](https://img.shields.io/badge/Node-22%2B-3c873a.svg)

Hts 从取词、截图、OCR、翻译到图标全部原创实现。它解决一个很具体的场景：**在没有 VPN、不能翻墙的电脑上，也能稳定地划词翻译**——把付费上游 API Key 放在你自己的服务器上，客户端只填一枚密钥。

### 数据与隐私

- 屏幕截图和 OCR 在本机处理；Hts 不会把截图图片上传到翻译服务。
- 选中的文字、OCR 识别结果或手动输入的文本，会发送给当前选择的翻译服务以生成译文。启用自动兜底时，请求也可能转发到备用服务。
- 翻译 API Key 保存在本机用户配置文件中，目前不是由系统密钥库加密保存；请只在可信设备上配置密钥。
- 详细的数据存储和处理说明见[使用说明的数据与隐私章节](docs/Hts产品使用说明.md#8-数据与隐私)。

---

## 它能做什么

| 能力 | 说明 |
|---|---|
| 划词翻译 | 在任意应用选中文字后按快捷键，直接出译文；取不到选区时自动转为框选识别 |
| 截图翻译 / 识别 | 冻结屏幕、鼠标拖框，OCR 后翻译或复制文字；截图交互：无整屏蒙层、跟随鼠标的放大镜、蓝色选区 |
| 截图复制 | 框选区域直接把图片写进剪贴板 |
| 统一翻译面板 | 划词、截图、手动输入共用一个不透明窗口；**原文可编辑**、语言对可切换、图钉可固定位置；`Enter` 翻译，`Shift+Enter` 换行 |
| 真·自动检测 | 截图 OCR 按脚本分组探测 + 拉丁语功能词打分，支持中 / 英 / 日 / 韩 / 法 / 德 / 西 / 俄 |
| 三通道翻译 | Google 免密钥、任意 OpenAI 兼容接口、自建翻译服务；主通道限流时自动降级备用模型或跨通道兜底 |
| 一码接入 | 自建服务只需粘贴一枚 `hts1.` 开头的密钥，服务地址自带其中；服务器可暂停 / 恢复 / 重置 / 作废每枚密钥 |
| 自动更新 | 启动后静默检查新版本，通知后可查看更新说明、下载并重启安装；不自动下载、不静默重启 |

设计上刻意做了两件事：**按快捷键时永远不会弹出常驻设置主界面**（它只驻留托盘，仅由主动入口打开）；**失败必须可见**（日志 + 通知 + 面板里写清原因和解决步骤，不会"按了没反应"）。

## 六个快捷键

默认都是 `Alt + 一个字母`，单手可按；全部可在「设置 → 快捷键」里点击重新录制，冲突会显示红色徽标并支持一键修改。

| 快捷键 | 动作 | 行为 |
|---|---|---|
| `Alt+T` | 划词 / 框选翻译 | 有选中文字直接翻译；没有选区自动进入框选模式 |
| `Alt+S` | 截图翻译 | 框选屏幕 → OCR → 翻译 |
| `Alt+O` | 截图识别 | 框选屏幕 → OCR → 文字复制到剪贴板 |
| `Alt+C` | 截图复制 | 框选屏幕 → 图片复制到剪贴板 |
| `Alt+M` | 打开翻译框 | 唤起统一面板；已打开时只前置且**不清空**你正在编辑的内容 |
| `Alt+H` | 打开 / 隐藏面板 | 显示 Hts 设置窗口 |

> 划词请在**别的应用**里选中文字后按快捷键。在 Hts 自己的窗口里测试必然失败——模拟复制只作用于当前前台窗口。

## 下载与安装

从 [Releases](https://github.com/qianying-Yu/Hts/releases/latest) 下载对应平台安装包：

| 平台 | 文件 | 说明 |
|---|---|---|
| macOS（Apple 芯片 / Intel 通用） | `Hts-<版本>-universal.dmg` | 拖入「应用程序」 |
| Windows 10 / 11（x64） | `Hts-Setup-<版本>-x64.exe` | 按向导安装；支持差分更新 |

每个 Release 附件里都有 `SHA256SUMS.txt`，可用 `shasum -a 256 -c SHA256SUMS.txt`（macOS）或
`Get-FileHash`（Windows）核对下载完整性。

### macOS 首次打开

- **已签名并公证的版本**：双击即可，无任何提示。
- **未签名版本**（维护者未配置 Developer ID 时）：系统会提示「无法验证开发者」。
  二选一：
  1. 在 Finder 里 **右键 → 打开**，再点「打开」；
  2. 或执行 `xattr -cr /Applications/Hts.app` 后重新打开。

### 首次运行需要两个权限（仅 macOS）

| 权限 | 用途 | 开启位置 |
|---|---|---|
| 辅助功能 | 读取你选中的文字（不改剪贴板） | 系统设置 → 隐私与安全性 → 辅助功能 |
| 屏幕录制 | 截图后 OCR | 系统设置 → 隐私与安全性 → 屏幕录制 |

授权后**重启 Hts** 才生效。

### Windows

首次运行 SmartScreen 可能提示「未知发布者」：点「更多信息 → 仍要运行」。
若安装包已做代码签名则不会出现。

## 自动更新

- 启动 15 秒后静默检查一次，之后每 4 小时一次；可在「设置 → 关于」关闭自动检查。
- 发现新版本会发一条系统通知；在「设置 → 关于」里可查看版本、更新说明、下载进度并重启安装。
- **下载与安装始终由你确认**：不自动下载、不静默重启，避免在计费网络或工作中被打断。
- macOS 若安装的是未签名版本，系统不允许自动安装更新；此时会明确提示并给出「打开发布页」按钮，手动下载新版即可。

## 从源码运行

```bash
git clone https://github.com/qianying-Yu/Hts.git
cd Hts
npm install
npm run assets     # 生成平台图标 + 下载 8 个 OCR 语言包 + 编译 macOS Vision helper（首次必须）
npm run dev
npm run dist:mac   # 或 npm run dist:win 打安装包（自动跑 check:release 校验产物）
```

`npm run assets` 会从 `resources/icon.svg` / `trayTemplate.svg` 生成各平台图标（`.png` / `.icns` / `.ico` / 托盘图标），下载 8 个 OCR 语言包（约 18 MB），并在 macOS 上编译 Vision helper。这些二进制产物不入库，clone 后必须执行一次。详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 翻译服务

设置 → 翻译服务，三选一，不锁定供应商：

| 通道 | 适合 | 配置 |
|---|---|---|
| Google 翻译 | 能访问境外网络、想零配置 | 无需 Key；长文本自动分段；也是其他通道失败时的兜底 |
| OpenAI 兼容接口 | 想要更好的译文质量 | 填 baseURL / Key / 模型；内置智谱、Gemini、DeepSeek、硅基流动一键预设；可配备用模型 |
| 自建翻译服务 | **无 VPN 的电脑**、多人共用、需要管控 | 只粘贴一枚密钥，其余全在服务端 |

**Hts 自建服务试用**：先通过邮件 [niceyu321@gmail.com](mailto:niceyu321@gmail.com) 申请试用。申请通过后，Hts 维护者会在服务器端签发一枚以 `hts1.` 开头的密钥；用户在「设置 → 翻译服务 → 自建翻译服务」中粘贴即可接入。服务地址和上游翻译配置由服务器管理，客户端不需要填写服务地址或上游 API Key。

## 文档

| 文档 | 面向 | 内容 |
|---|---|---|
| [《Hts 产品使用说明》](docs/Hts产品使用说明.md) | 使用者 | 安装、权限、六个功能、设置项逐项说明、常见问题排查 |
| [《Hts 产品开发中的疑难问题和解决方案》](docs/Hts产品开发中的疑难问题和解决方案.md) | 开发者 | 30+ 个真实踩坑：Electron 45、取词、截图窗口竞态、OCR 语言检测、429 兜底、CSS 特异性、配置迁移、离屏验证技法 |
| [《Hts 产品的后续功能延展》](docs/Hts产品的后续功能延展.md) | 维护者 / PM | 分阶段路线图、优先级与验收标准、技术债清单、明确的 Non-goals |
| [《Hts 发布与更新维护指南》](docs/Hts发布与更新维护指南.md) | 维护者 | 版本发布、签名与公证、自动更新原理、回滚、更新排错 |
| [CHANGELOG.md](CHANGELOG.md) | 所有人 | 每个版本改了什么 |

## 技术栈与结构

Electron 45 · electron-vite 6 · Vite 8 · React 19 · TypeScript 5.9。macOS OCR 用 Swift + Vision（离线），Windows 用 tesseract.js + 预置语料；客户端支持配置自建翻译服务。

```
src/shared/    共享类型、默认配置、密钥协议、更新状态机
src/main/      取词 / 截图 / OCR / 翻译 / 窗口 / 快捷键 / 更新 / 配置迁移
src/preload/   contextBridge 最小 API
src/renderer/  设置页、统一翻译面板、截图框、样式系统
server/        ⚠️ 已废弃的上一版中继，仅作存档，不要基于它开发
scripts/       构建、下载、公证、测试脚本
docs/          产品文档与发布指南
.github/       Release 工作流（双平台构建 + 原子发布）
```

## 已知限制

- **签名取决于维护者是否配置证书**：配置 Developer ID 后 macOS 可无警告安装并静默自动更新；
  未配置时需手动放行，且 macOS 无法自动安装更新（应用会引导到发布页）。
- **Windows 尚未做真机完整验证**（截图坐标换算、AX 取词回退路径需实测）。
- macOS 的 AX 取词对部分 Electron 应用无效，已实现剪贴板哨兵回退。
- 打包时 `asar: false`：tesseract.js v7 的 worker 需要真实文件路径，放进 asar 会失败。
- `server/` 是废弃的旧协议中继，与当前客户端不兼容，保留仅供存档。

## 许可证

[MIT](LICENSE) © 2026 Elo。图标为原创几何化 H 艺术字，未使用任何第三方素材。OCR 语言包来自 [tesseract-ocr/tessdata_fast](https://github.com/tesseract-ocr/tessdata_fast)，遵循其自身许可，由 `npm run ocr:tessdata` 按需下载、不随本仓库分发。

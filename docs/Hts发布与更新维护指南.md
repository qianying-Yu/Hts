# Hts 发布与更新维护指南

面向维护者：如何把一个新版本发到所有已安装用户的机器上，以及签名、公证、回滚怎么做。
使用者请读 [《Hts 产品使用说明》](Hts产品使用说明.md)。

---

## 1. 先弄清三件事

### 1.1 更新是怎么工作的

打包时 electron-builder 会生成两份「更新清单」并随 Release 上传：

| 平台 | 清单文件 | 安装包 |
|---|---|---|
| macOS | `latest-mac.yml` | `Hts-<版本>-arm64.zip` / `x64.zip`（自动更新用）+ 对应架构 `.dmg`（首次安装用） |
| Windows | `latest.yml` | `Hts-Setup-<版本>-x64.exe`（同时用于安装与差分更新） |

客户端启动 15 秒后静默检查，之后每 4 小时一次，请求：

```
https://github.com/qianying-Yu/Hts/releases/latest/download/latest-mac.yml   （macOS）
https://github.com/qianying-Yu/Hts/releases/latest/download/latest.yml       （Windows）
```

发现更高版本 → 托盘通知 → 用户在「设置 → 关于」点「下载」→ 进度条 → 「重启并安装」。
检查地址来自 `package.json` 的 `build.publish`，客户端代码里没有硬编码。

### 1.2 一个硬约束：macOS 自动更新必须签名

`electron-updater` 在 macOS 上通过 Squirrel.Mac 安装更新，**会校验代码签名**。
未签名的应用会在下载/安装阶段报 `Could not get code signature`。

因此：

| 你的签名状态 | 陌生人能装吗 | 能自动更新吗 |
|---|---|---|
| 未签名 | 能，但要手动放行（右键打开 / `xattr -cr`） | **不能**，会自动降级为「打开发布页」手动下载 |
| 已签名（Developer ID） | 能，正常双击即可 | 能 |
| 已签名 + 已公证 | 能，且离线也不被拦 | 能 |

代码里已经处理了这个降级：错误文案会说明原因并给出发布页按钮，不会出现点了没反应的死按钮。
所以**没有证书也能先发布**，只是 macOS 用户每次要手动升级。

### 1.3 要花钱的部分（只有这里需要你本人操作）

| 项目 | 用途 | 费用 | 必需性 |
|---|---|---|---|
| Apple Developer Program | 签发 Developer ID Application 证书 + 公证 | **$99/年** | macOS 自动更新需要 |
| Windows 代码签名证书（OV/EV） | 消除 SmartScreen 警告，可选自动更新 | 约 ¥1,000–3,000/年 | 不强制，但陌生人体验差距很大 |

证书、密码、App 专用密码**只放 GitHub Secrets**，永远不进仓库。仓库里只有配置和脚本。

---

## 2. 一次完整发布（推荐路径：CI）

### 2.1 改版本号

```bash
cd Hts
npm version patch --no-git-tag-version     # 0.1.1 -> 0.1.2；也可 minor / major
```

同时在本仓库 `CHANGELOG.md` 顶部加一节，标题必须是：

```markdown
## [0.1.2] - 2026-12-05
```

CI 会按这个标题抽取内容作为 Release 说明；**缺这一节发布会失败**（避免发出空白说明页）。

### 2.2 本地自检

```bash
npm run typecheck
npm run test:translate
npm run test:updater
npm run test:release   # 校验发布门禁脚本自身（不需要产物）
npm run build
```

### 2.2.1 产物门禁：`check:release`

`test:release` 只验证门禁脚本自己的逻辑。真正检查产物的是 `check:release`，
它必须在**打包之后**运行，读 `dist/`：

```bash
npm run check:release                                  # 按当前系统判断平台
node scripts/check-release.mjs --dir dist --platform mac
node scripts/check-release.mjs --dir dist --platform win
```

它不只看文件在不在，还会逐条核对：

| 检查项 | 不做会怎样 |
| --- | --- |
| `latest-mac.yml` / `latest.yml` 存在 | 客户端永远认为「已是最新」，更新静默失效 |
| 清单里的 `version` == `package.json` | 全量用户被卡在旧版，且没有任何报错 |
| 清单指向的 zip / exe 就在同目录 | 下载 404，更新报错 |
| 清单里的 `sha512` 与实际文件一致 | 下载完成但校验失败，反复重试 |
| 体积与清单一致 | 同上，且难定位 |
| macOS 更新包是 `.zip` 不是 dmg | Squirrel.Mac 无法更新 |
| `Hts.app/Contents/Resources/app-update.yml` 存在 | 客户端读不到更新源 |
| 其中的 `provider` / `owner` / `repo` 与 `package.json` 一致 | 检查更新 404（拼错仓库名最常见） |

**为什么需要这一层**：electron-builder 打包成功 ≠ 用户能更新。清单里的版本、
哈希、内嵌 `app-update.yml` 任何一个对不上，用户侧表现都是「点了检查更新没反应」，
而 CI 日志全绿。这个脚本把静默失败变成构建期红灯。

> ⚠️ `electron-builder --dir` 只解包、不产出 dmg/zip，**不会写 `app-update.yml`**。
> 用 `--dir` 做快速验证后跑 `check:release` 会报「app-update.yml 缺失」——这是
> 预期行为，不是 bug。要验证更新链路必须打完整包（`npm run dist:mac`）。

### 2.3 提交并打标签

```bash
git add -A
git commit -m "release: v0.1.2"
git tag v0.1.2
git push origin main --tags
```

推送 `v*` 标签即触发 `.github/workflows/release.yml`：

1. **校验**：标签必须等于 `package.json` 的 `version`，否则直接失败；
2. **构建 macOS（arm64 + x64）**：`npm run assets` → 打包 dmg + zip → 有证书则签名并公证（`scripts/notarize.cjs`）→ 跑 `check-release.mjs` 核对清单/哈希/`app-update.yml` → 上传 artifact；
3. **构建 Windows（x64）**：图标 + OCR 语料 → 打包 NSIS → 跑 `check-release.mjs` 核对清单/哈希 → 上传 artifact；
4. **原子发布**：两个平台都成功后，下载全部产物 → 生成 `SHA256SUMS.txt` → 建 Release 并上传。

任何一步失败，Release 都不会出现（`publish` job 依赖两个构建 job 成功），
已安装用户也就收不到半成品更新。这是刻意设计的。

### 2.4 发布后验证（30 秒）

```bash
gh release view v0.1.2 --json assets --jq '.assets[].name'
```

必须同时看到：`Hts-0.1.2-arm64.dmg`、`Hts-0.1.2-x64.dmg` 及对应 zip、
`Hts-Setup-0.1.2-x64.exe`、`latest-mac.yml`、`latest.yml`、`SHA256SUMS.txt`。

再确认 `latest-mac.yml` 里的 `version` 是新版本、`path` 指向的 zip 名字对得上：

```bash
curl -sL https://github.com/qianying-Yu/Hts/releases/latest/download/latest-mac.yml | head -20
```

### 2.5 真实端到端验证自动更新（强烈建议每次首发前做一次）

1. 用**上一个版本**的安装包装到本机（例如 0.1.1）；
2. 发布新版本；
3. 打开旧版，等 15 秒（或在「关于」里点「检查更新」）；
4. 看到「发现新版本」→ 下载 → 重启并安装；
5. 重启后版本号应为新版。

未签名的 macOS 在第 4 步会提示改为手动下载，这属于预期行为。

---

## 3. 配置签名与公证

### 3.1 macOS：Developer ID

1. 加入 [Apple Developer Program](https://developer.apple.com/programs/)（$99/年）；
2. 钥匙串访问 → 证书助理 → 从证书颁发机构请求证书 → 生成 CSR；
3. developer.apple.com → Certificates → 新建 **Developer ID Application** → 上传 CSR → 下载 `.cer`；
4. 双击导入钥匙串，确认「我的证书」里该证书带私钥；
5. 右键导出为 `.p12`，设一个密码；
6. 转成 base64 放进 Secret：

```bash
base64 -i DeveloperID.p12 | pbcopy     # macOS，复制到剪贴板
```

7. 生成 App 专用密码：appleid.apple.com → 登录与安全 → App 专用密码。

GitHub → Settings → Secrets and variables → Actions 添加：

| Secret | 值 |
|---|---|
| `MAC_CSC_LINK` | 上一步 base64 后的 p12 内容 |
| `MAC_CSC_KEY_PASSWORD` | 导出 p12 时设的密码 |
| `APPLE_ID` | Apple 账号邮箱 |
| `APPLE_APP_SPECIFIC_PASSWORD` | App 专用密码（不是登录密码） |
| `APPLE_TEAM_ID` | developer.apple.com → Membership 里的 Team ID |

四个 `APPLE_*` 缺任意一个，`scripts/notarize.cjs` 会**跳过公证但不报错**，
构建继续产出未公证的包——这样没有账号的贡献者也能正常打包。

本地验证签名是否生效：

```bash
codesign -dv --verbose=2 "dist/mac-universal/Hts.app"
spctl -a -vv "dist/mac-universal/Hts.app"     # 期望 accepted / Notarized Developer ID
xcrun stapler validate "dist/mac-universal/Hts.app"
```

### 3.2 Windows：代码签名

最简单的做法是买一张 OV/EV 证书（或云签名服务），导出 `.pfx`，然后：

```bash
base64 -i cert.pfx | pbcopy
```

添加 Secrets：`WIN_CSC_LINK`（base64 pfx）、`WIN_CSC_KEY_PASSWORD`。
`electron-builder` 会自动使用它们签名 NSIS 安装包。

没有证书时：Windows 仍能安装，只是 SmartScreen 会提示「未知发布者」，
用户需点「更多信息 → 仍要运行」。功能不受影响，自动更新也仍可用
（Windows 的 NSIS 更新不强制签名校验）。

### 3.3 本地临时跳过公证

```bash
HTS_SKIP_NOTARIZE=1 npm run dist:mac
```

---

## 4. 本地手动发布（不走 CI）

适合临时验证或 CI 不可用时。前提：本机已配置 `GH_TOKEN`（classic PAT，勾 `repo`）。

```bash
export GH_TOKEN=ghp_xxx
npm run assets
npm run build

# macOS：本机签名 + 公证
npm run release:mac          # = 打包（--publish never）+ check:release

# Windows 需要在 Windows 机器上执行
npm run release:win
```

先打包、过门禁，再手动上传 —— 这样错的东西不会到 Release 上：

```bash
# 确认产物合格（版本/哈希/app-update.yml 全对）
npm run check:release -- --dir dist --platform mac

gh release create v0.1.2 dist/*.dmg dist/*.zip dist/latest-mac.yml \
  dist/*.blockmap --title "Hts v0.1.2" --notes-file notes.md --latest
```

如果你更信任 electron-builder 自己上传，把最后一步换成
`npx electron-builder --mac --arm64 --x64 --publish always`。
注意：**它是立即公开的**，没有 CI 那种「全部成功才出现」的保护，
也不会在发布前过 `check:release`。建议本地只用来验证，正式发布走 CI。

---

## 5. 回滚

### 5.1 撤回一个有问题的版本

```bash
# 1) 把该 Release 标记为 pre-release，latest 指针会自动回退到上一个正式版
gh release edit v0.1.2 --prerelease

# 2) 或直接删除（已安装用户不会降级，但新用户拿不到坏版本）
gh release delete v0.1.2 --yes
```

已安装新版的用户不会自动降级（`allowDowngrade = false`）。
要让所有人回到旧版，必须**发一个更高的版本号**，内容回退——这是唯一可靠的方式。

### 5.2 更新源不可用

GitHub Releases 挂掉时，客户端只会进入「检查失败」状态并保留手动发布页入口，
不影响翻译主功能。检查失败不弹模态框，只在「关于」页显示。

---

## 6. 更新相关排错表

| 现象 | 原因 | 处理 |
|---|---|---|
| 客户端一直提示「已是最新版本」 | Release 还是**草稿**，或 `latest*.yml` 没上传 | 发布 Release；核对附件清单 |
| `Cannot find latest-mac.yml` | 只传了 dmg，没传 zip/yml | 重新构建并上传 `latest*.yml` 与 `*blockmap` |
| macOS 下载后「重启」按钮消失 | 未签名，Squirrel 拒绝安装 | 属预期；配置 Developer ID 后可自动装 |
| `Could not get code signature` | 同上 | 同上 |
| Windows 更新后仍是旧版本 | 安装的是便携版而非 NSIS 安装版 | 改用 `Hts-Setup-*.exe` 安装 |
| 检查更新 403 | 仓库转私有，或企业代理拦截 | 公开仓库不需要 token；检查网络 |
| `spctl` 拒绝 | 公证未做 / 未 staple | 检查 `APPLE_*` 四个 secret 是否齐全 |
| CI 报「标签与版本不一致」 | 忘了改 `package.json` 或忘了提交 | 改版本 → 提交 → 重新打标签 |
| `check:release` 报 `app-update.yml` 缺失 | 用 `--dir` 打包，或没配 `build.publish` | 打完整包；确认 `package.json` 里有 `publish` |
| `check:release` 报版本不一致 | 打包前没重新 `npm run build`，用的是旧产物 | 清 `dist/` 重新打包 |
| `check:release` 报 `owner/repo` 不一致 | `build.publish.owner/repo` 与真实仓库不符 | 改 `package.json` 后重新打包（改 yml 无效，它内嵌在 app 里） |
| CI 报「CHANGELOG.md 里没有 x.y.z」 | 没写发布说明 | 按 `## [x.y.z] - 日期` 补一节 |

---

## 7. 更新机制的设计取舍（为什么这么做）

- **不自动下载**：`autoDownload = false`。陌生人可能在计费网络下，突然吃掉几十 MB 不合适。
  发现新版本只通知，下载由用户点。
- **不静默重启**：`autoInstallOnAppQuit = false`。翻译工具随时在用，强制重启会打断工作。
- **检查失败不打扰**：只在「关于」页展示，不弹窗。主功能不受影响。
- **降级可见**：未签名导致无法自动安装时，明确说明原因并给手动入口，而不是留一个失效按钮。
- **发布原子化**：双平台全部构建成功才公开 Release，避免只发了一半。
- **校验和不省略**：`SHA256SUMS.txt` 让用户能核对下载完整性。

---

## 8. 相关文件

| 文件 | 作用 |
|---|---|
| `src/main/updater.ts` | 主进程：检查节流、下载、安装、通知、状态广播 |
| `src/shared/update.ts` | 纯状态机与错误翻译（可单测，不依赖 Electron） |
| `src/renderer/src/main.tsx` | 关于页更新卡片、自动检查开关 |
| `scripts/notarize.cjs` | `afterSign` 公证钩子（无凭据自动跳过） |
| `scripts/extract-changelog.mjs` | 从 CHANGELOG 抽取 Release 说明 |
| `scripts/test-updater.mjs` | 23 项更新状态机回归 |
| `.github/workflows/release.yml` | 双平台构建 + 原子发布 |
| `resources/entitlements.mac.plist` | Hardened Runtime 权限（JIT / 库校验） |
| `package.json` → `build.publish` | 更新源（GitHub Releases） |

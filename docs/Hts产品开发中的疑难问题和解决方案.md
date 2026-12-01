# Hts 产品开发中的疑难问题和解决方案

> 覆盖 v0.1.0 从零搭建到自建服务上线的全部踩坑记录　|　整理日期：2026-11-29
> 技术栈：Electron 45 / electron-vite 6 / Vite 8 / React 19 / TypeScript 5.9 / Node 22

这份文档记录的都是实际发生过、且已修复或已明确边界的问题。每条按「现象 → 根因 → 解法」组织，重点条目补代码级细节和验证方式。

---

## 一、问题总览

| # | 分类 | 现象 | 根因 | 解法 |
|---|---|---|---|---|
| 1 | Electron 45 | `clipboard.readImage/writeImage` 报错 | 45 移除了同步图片剪贴板 API，改 W3C 异步 | `readText(): Promise` + `write(ClipboardItem[])` |
| 2 | Electron 45 | `window-all-closed` 里 `preventDefault` 无效 | 该事件无参数 | 注册空监听即可覆盖默认退出行为 |
| 3 | 运行时 | `npm run dev` 只剩 Vite 5173、窗口起不来 | 宿主终端注入 `ELECTRON_RUN_AS_NODE=1`，Electron 退化成纯 Node | `scripts/dev.mjs` 启动器统一 `delete env.ELECTRON_RUN_AS_NODE` |
| 4 | 运行时 | 浏览器打开 5173 白屏 `getConfig undefined` | 无 preload，`window.hts` 不存在 | BootGate 引导页 + ErrorBoundary；启动逻辑补首次运行开窗 |
| 5 | 图标 | dev 下 Dock / 任务栏是 Electron 原子图标 | Dock 图标来自宿主 bundle；`baseWindowOptions` 无 `icon`；`extraResources` 漏带图标 | `app.dock.setIcon`（show 之后调用）+ 全局 `icon` + 补 extraResources |
| 6 | 打包 | tesseract worker 在 asar 内失败 | worker 需要真实文件路径 | `asar: false` |
| 7 | 快捷键 | 「按了完全没反应」 | 三条叠加：config 里 `Alt+0`（数字零）而非 `Alt+O`；在 Hts 自己窗口测划词；失败只发通知且系统未授权通知 | 修配置、统一 `fail()` 三路可见、状态徽标、banner 说明 |
| 8 | 交互语义 | 取不到选中文字就报错，用户认为逻辑错 | 真实诉求是「屏幕静止 → 拖框 → 识别」 | 无选区自动降级 `runRegionTranslate()`，不报错 |
| 9 | 快捷键 | 默认值太长、冲突不可见 | `CommandOrControl+Alt+` 前缀 | 改 `Alt+`，一次性迁移 + 点击红色徽标直接录制 |
| 10 | 取词 | 部分 Electron 应用取不到词 | macOS AX 不覆盖所有应用 | 剪贴板哨兵法 + 模拟复制，helper 超时 8s → 2.5s |
| 11 | 截图 | 冻结背景里拍进了 Hts 自己的窗口 | 抓屏发生在创建 overlay 之前 | 抓屏前挂起 Hts 窗口，等合成器生效 |
| 12 | 截图 | 按快捷键闪一个透明空窗 | `loadPage` 后立即 `show()` | `ready-to-show` + 1200ms 兜底 |
| 13 | 截图 | 遮罩偶尔永久卡死 | 框选 Promise 无超时 | 90s 超时 + `try/finally` 恢复 |
| 14 | 窗口 | 截图把设置主界面一起带到前台 | `focus()` 激活整个 app | 挂起时隐藏；**只恢复钉住的结果面板，不恢复设置窗口** |
| 15 | 窗口 | `win.hide()` 后未钉住的翻译面板被销毁 | `hide()` 触发 `blur`，被自动关闭逻辑吃掉 | `captureSuspend` 标志屏蔽挂起期间的 blur |
| 16 | 窗口 | 窗口已隐藏但抓屏仍带残影 | 合成器异步 | 等待约 140ms 再 `getSources` |
| 17 | 视觉 | 全屏暗色蒙层不像 Bob | 早期实现压暗整屏 | 删 `.capture-mask`，改无蒙层 + 132px 放大镜 + 蓝色选区 |
| 18 | OCR | 纯日语截图返回空 / 中文被认成繁体错字 | Vision `recognitionLanguages` 是**有序优先级列表**，不是并行多语言 | helper 改为接收有序语言参数，按本次源语言动态推导 |
| 19 | OCR | 日语等小语种划词/识别不准 | 语料只有 eng+chi_sim；helper 硬编码中英；`sourceLang` 默认 `en` 把日语当英语 | 补 8 包语料、动态语言推导、默认改 `auto` |
| 20 | OCR | 「自动检测」其实是假的 | `visionLanguages()` 明确忽略 `auto`，实际走中英基线 | 分脚本并行 probe + 拉丁语功能词打分，回填 `detectedLang` |
| 21 | OCR | 8 个语言 probe 全并行反而更慢 | 多进程抢 CPU | 分两组：脚本组并行命中即返回，未命中再跑拉丁组 |
| 22 | 翻译 | `HTTP 429: [object Object]` | `{"error":{"message":...}}` 被直接 `String()` | 递归展开 error/message/msg/detail/数组/HTML + 状态码中文诊断 |
| 23 | 翻译 | 智谱 1305 高峰期刷屏重试 | 平台侧过载，**不是余额、不是 Key** | `classifyFailure()` 分类、过载退避 `[1500,3500,6000]`、备用模型自动降级 |
| 24 | 翻译 | 免费档 1305 时框选流程没结果 | 主通道被挡，且日志不显示阶段 | `onPhase` 阶段回传 + 跨通道兜底 Google + 长文本分段 |
| 25 | 翻译 | 无 VPN 环境自建服务失败后白等 20s | 兜底去请求了不可达的 Google | selfhost 失败改兜底已配置的 OpenAI 兼容通道，没配就直接报错 |
| 26 | 主题 | 改主题完全不生效 | 只设了 `nativeTheme.themeSource`（仅影响原生控件），CSS 没有 `[data-theme='light']` | `theme.ts` 写 `<html data-theme>` + 订阅配置变更 + 跟随系统 |
| 27 | UI | 离屏/禁用 GPU 时整页空白 | `animation + fill-mode: both` 停在首帧 `opacity:0` | 改 `@starting-style` + transition |
| 28 | UI | 浅色模式主按钮 hover 后白底白字 | `.btn:hover:not(:disabled)` (0,3,0) 压过 `.btn.primary` (0,2,0) | 显式重设 `.btn.primary:hover/:active:not(:disabled)` 蓝底白字 |
| 29 | UI | 下拉点开后每个选项都带箭头、样式全乱 | 箭头画在 `<select>` 的 `background-image`，Chromium 把背景图复用到每个 `<option>` | 新增 `Select` 组件，箭头改由 `.select-wrap::after` 绘制 |
| 30 | UI | `background` 简写把下拉箭头擦掉 | 简写重置 `background-image` | 改 `background-color` |
| 31 | 交互 | 两个翻译窗口样式/行为不一致 | 手动窗与结果窗是两套 UI | 彻底删第二个窗口，合并为唯一统一面板 |
| 32 | 交互 | 编辑后连按 Enter 结果串台 | 异步翻译的旧推送覆盖新结果 | `currentRun` 单调 token 丢弃过期 `onPhase` / 结果 |
| 33 | 交互 | 编辑中的原文被服务端推送覆盖 | OCR 阶段回填无差别写入 | `dirtyRef` 标记，用户开始编辑后不再同步 |
| 34 | 交互 | 图钉「固定」却在新结果到来时自动解除 | 旧逻辑 `showResult()` 里 `pinned=false` | 去掉自动解钉，位置/层级/失焦行为全部保持 |
| 35 | 交互 | 中文输入法选词时误提交 | Enter 与 IME 确认键冲突 | 排除 `isComposing` / `keyCode===229` / 修饰键 / select 焦点；React 用 `nativeEvent.isComposing` |
| 36 | 配置 | 改了默认代码，老用户完全不生效 | `config.json` 永久覆盖 `DEFAULT_CONFIG` | 一次性迁移 + `migrations` 标记数组 |
| 37 | 配置 | 用户手动选的值被下次启动改回去 | 迁移条件写成「只要等于旧值」 | 只迁移仍等于旧**默认**的项，写 marker 保证执行一次 |
| 38 | 配置 | 删 provider 后老配置留死字段 | 历史配置未清理 | provider 回退 google + 删字段 + 补新块 |
| 42 | 验证 | 离屏加载 `out/renderer` 子资源 404 / React 不挂载 | 自定义协议未注册特权 | `registerSchemesAsPrivileged` + `protocol.handle` 在 `whenReady` 之后 |
| 43 | 验证 | `contextBridge` 整体加载失败 | 传了 Proxy（不可克隆） | 只传普通对象；返回值改用 DOM `data-*` 回读 |
| 44 | 验证 | 设置页在离屏脚本里 React 崩 | mock preload 缺 `getShortcutStatus`，`status.find` 报错 | mock 必须返回数组 |
| 45 | 验证 | CDP 强制 hover 挂起 | `CSS.forcePseudoState` 在本机沙箱卡住 | 从真实 stylesheet 克隆 `:hover` 规则为 `.force-hover` 类 |
| 46 | 验证 | 主进程逻辑不好测 | 依赖 Electron 运行时 | `typescript.transpileModule` + `Module._load` 注入 stub，跑纯 Node |

---

## 二、重点复盘

### 2.1 「快捷键完全不生效」——三个独立原因叠加

这是最有代表性的一次：用户报「指令完全不生效」，但热键系统本身其实是好的。独立探针注册 7 个组合全部 `REG_OK`，真实应用日志里也能看到 `[hts] shortcut fired: selection`。真正原因是三件事叠在一起：

1. `config.json` 里 `ocr` 被存成了 `CommandOrControl+Alt+0`——**数字零而不是字母 O**，按 `⌘⌥O` 当然没反应；
2. 用户在 **Hts 自己的窗口**里选中文字测试划词，而 `getSelectedText()` 的回退是「写哨兵 → 模拟 `⌘C` → 读剪贴板」，模拟复制只作用于当前前台窗口，取不到任何东西；
3. 当时的失败提示只走 `Notification`，macOS 未允许通知时会被静默丢弃，于是表现为「按了什么都没发生」。

修复不是改热键注册，而是改**可观测性**：`actions.ts` 抽出统一 `fail(title, detail, hint)`，同时打日志、发通知、**弹结果浮窗写清原因和解决步骤**；`shortcuts.ts` 每个组合注册都打 `[hts] shortcut OK/FAIL`、回调打 `fired`、异常用 `.catch()` 兜住（`void triggerAction()` 会吞掉 rejection）；新增 `getShortcutStatus()` IPC，设置页每行显示真实徽标。同时把「在本窗口点测试必然失败」写进页面 banner。

> **经验**：用户说「功能没生效」时，先区分「没触发」「触发了但失败」「失败但没反馈」。第三类最容易误判成第一类。

### 2.2 截图窗口竞态：从「恢复原状」到「永不弹出」

截图链路的问题是层层叠加的：

- `startCapture()` 创建全屏 overlay 并 `focus()` → Electron/macOS **激活整个 app**，把设置窗口和任何 `alwaysOnTop` 的结果面板一起带到前台；
- `desktopCapturer.getSources` 抓屏发生在创建 overlay **之前**，这些窗口会被拍进冻结背景；
- `win.hide()` 会触发 `blur`，未钉住的翻译面板会被 `created.on('blur')` 自动 `closeResult()` **销毁**；
- 窗口隐藏后截图仍有残影，需要等合成器约 140ms。

第一轮方案是「挂起 → 截图 → 恢复原状（用 `showInactive()` 不抢焦点）」，并加了 `captureSuspend` 标志屏蔽挂起期间的 blur。但用户明确纠偏：**「按键操作后不要弹出常驻菜单栏 / 托盘这个界面」**——「恢复」这个方向本身就是错的。

最终语义定为：**设置主窗口是托盘常驻入口，只能由用户显式动作打开，永远不因快捷键被带出来**。于是删掉 `restoreSettings()`，`resumeHtsWindows()` 只恢复用户主动钉住的结果面板；启动条件从 `firstRun || !app.isPackaged` 改成 `if (firstRun)`，dev 不再每次启动都弹设置窗。设置窗口仅存三个入口：托盘「偏好设置…」、`Alt+H`、`second-instance`。

整个函数重构为单一 `try/finally`，把成功 / ESC 取消 / `getSources` 异常 / `cancelCapture()` 四条恢复路径全部覆盖。

> **经验**：用户纠正的是「产品定位」而不是「实现细节」。听到「不要弹出这个界面」时，要问的是「这个界面应该由谁打开」，而不是「怎么让它更安静地回来」。

### 2.3 OCR 自动检测：鸡生蛋问题

之前跟用户说「截图日语选自动检测也行」是**错的**——`visionLanguages()` 明确忽略 `auto`，实际走的是中英基线。难点在于：

- OCR 在**像素**上工作，识别前没有任何文本可供语言检测；
- Vision 的 `recognitionLanguages` 是**有序优先级列表**，不是多语言并行：`["zh-Hans","en-US","ja-JP"]` 会让纯日语返回空，`["ja-JP",...]` 又把简体中文认成繁体错字（「这是一个中文识别测试」→「逆是一个中文沢别測試」）；
- tesseract 每个语言都要预加载模型；
- 拉丁语系（法/德/西/英）靠优先级列表根本分不开。

最终方案：

| 组 | 做法 |
|---|---|
| 脚本组 | `AUTO_GROUPS` = ja（假名）/ ko（谚文）/ ru（西里尔）/ zh-CN（汉字），各设阈值 0.1 / 0.1 / 0.18 / 0.12，按文字占比判定 |
| 拉丁组 | `LATIN_GROUPS` 各语言单独 probe，按**功能词 ×3 + 特征字符 ×1** 打分，最高非零分胜出 |
| Vision | 先 4 个脚本 probe 并行（命中即返回，约 0.9s），未命中再 4 个拉丁 probe 并行（总约 2.1s） |
| tesseract | 串行 probe + 拉丁一次多语言 `fra+deu+spa+eng` 后打分 |

有个反直觉的实测：**8 个 probe 全并行反而更慢（1.6–2.4s）**，因为多个 helper 进程抢 CPU。检测结果放进 `OcrResult.detectedLang`，`actions.ts` 在 `sourceLang === 'auto'` 时用它作为翻译源语言，避免翻译端二次猜测。

> **经验**：「自动」两个字要能说清代价。文档里明确写了「自动检测比指定语言多几次探测，明确知道语种时手动选更快」。

### 2.4 429 / 1305：把「服务商黑话」翻译成人话

`HTTP 429: [object Object]` 的根因很小：把 `{"error":{"message":"..."}}` 直接 `String()` 了。但顺着修下去，形成了一整套失败治理：

1. **错误解析**：递归展开 `error` / `message` / `msg` / `detail` / 数组 / 纯文本 / HTML；
2. **失败分类**：`classifyFailure()` → `quota | usage-cap | overload | rate | network | other`，智谱业务码优先（1113 欠费、1302/1305 过载、1308/1310 周期上限）；
3. **分级退避**：过载 `[1500, 3500, 6000]`，其它 `[700, 1600, 2400]`；欠费 / 周期上限快速失败不空转；尊重 `Retry-After`；
4. **备用模型**：主模型 overload/rate 且配了 `fallbackModel` 时自动切换，provider 标注「限流自动切换」；
5. **阶段可见**：`TranslateHooks.onPhase` 把重试 / 换模型 / 兜底 / 分段实时推到结果窗；
6. **跨通道兜底**：过载 / 限流 / 额度 / 网络 / 5xx 自动改走 Google 免密钥端点；400/401/403/404 **不兜底**，避免掩盖配置错误；Google 长文本按约 1200 字符在换行 / 空格处切割后顺序拼接；
7. **无 VPN 特例**：自建服务失败**绝不兜底 Google**（不可达，白等 20s），改兜底已配置的 OpenAI 兼容通道，没配就直接报错。

> **经验**：免费档过载是常态而非异常。默认策略应该是「差一点的译文 > 没有译文」，但配置错误必须原样暴露。

### 2.5 下拉框「点开后满屏箭头」

根因很隐蔽：所有下拉箭头都画在 `<select>` 自身的 `background-image` 上（SVG chevron）。**Chromium 在绘制原生下拉弹层时，会把 select 的这张背景图复用到每一个 `<option>` 上**，于是点开后每个选项各带一个箭头，看起来就是「框内全是箭头、样式全乱」。

修法从结构上隔离：新增 `src/renderer/src/select.tsx`，箭头改由包裹层 `.select-wrap::after` 绘制，`<select>` 自身彻底不带 `background-image`，各 `option` 规则补 `background-image: none` 双保险；`.select:focus` 的 `background` 简写改 `background-color`（简写会重置 `background-image`）。三种变体（设置页 / 面板 / 截图栏）共 8 个下拉统一替换，箭头颜色按深浅主题和场景分别保留。

> **经验**：原生控件的伪元素/弹层绘制不归 CSS 完全控制。装饰性别画在 `<select>` 自己身上。

### 2.6 统一翻译面板：一次「删代码」式重构

用户要求「手动翻译和划词翻译合起来，截图翻译和手动翻译共用一个 UI，划词取到的词可编辑，`Alt+M` 直接唤起划词翻译的框」。判断后决定**彻底删掉第二个窗口**，而不是做两个窗口的同步：`manual.html` / `manual.tsx` / `src/main/manual.ts` 全删，vite 入口、`PageName`、IPC、托盘引用全清，只留 `result` 窗口/页面。

三个隐蔽问题：

- **并发串结果**：编辑后连按 Enter，旧翻译的 `onPhase` / 结果会覆盖新的 → `currentRun` 单调 token，过期推送直接丢弃；
- **编辑被覆盖**：OCR 分阶段回填时用户已开始编辑 → `dirtyRef`，只在新结果或用户未编辑且原文为空时同步；`onResultUpdate` **刻意不同步语言对**，否则服务端旧值会把用户刚选的语言覆盖回去；
- **图钉语义冲突**：旧逻辑 `showResult()` 里 `pinned=false`，与「固定」语义直接矛盾 → 去掉自动解钉，位置不动、失焦不关、层级提高。

`Alt+M` 走 `showPanel()`：窗口已存在只 `show/focus` 且**不清空编辑内容**，并加 `keepalive` 标记让主动唤起的框失焦不自动关（方便跨窗口复制）。

### 2.7 配置迁移：默认值改了，老用户纹丝不动

`config.json` 一旦存在就会永久覆盖 `DEFAULT_CONFIG`。所以「把默认源语言从 `en` 改成 `auto`」「把 `CommandOrControl+Alt+` 改成 `Alt+`」「删掉 youdao/deepl」「selfhost 三字段收敛成一枚密钥」这四件事，光改代码对已有用户全部无效。

统一解法：`src/main/config.ts` 里每条都是**一次性迁移 + `migrations` 标记数组**。关键细节是迁移条件必须写成「只迁移仍等于旧默认值的项」——否则用户后来手动选了英语，下次启动又被改回 `auto`。标记持久化保证整个过程只跑一次。`persist()` 还加了 `configFile` 懒解析防护，避免 `setConfig` / `resetConfig` 早于 `loadConfig` 时 ENOENT。

`deviceId` 也在这一层生成并持久化，用于「一码一次激活」。

### 2.8 离屏验证：一套被逼出来的方法论

无头环境下验证 Electron UI 很折磨，最后沉淀出一套固定做法：

| 坑 | 做法 |
|---|---|
| `file://` / `http://127.0.0.1` 加载 `out/renderer` 失败 | 自定义 `hts://` 协议，`protocol.handle` 必须在 `app.whenReady()` 之后 |
| 子资源被 CORS 拦截、React 不挂载 | `protocol.registerSchemesAsPrivileged`（standard / secure / supportFetchAPI / corsEnabled） |
| `contextBridge` 整体失效 | 不能传 Proxy（不可克隆），只传普通对象；桥接函数返回值不可靠，改用 preload 写 DOM `data-*` 让页面读回 |
| 设置页 React 崩 | mock preload 的 `getShortcutStatus` 必须返回数组，否则 `status.find` 报错 |
| 截图空白 | `capturePage()` 需要 `show: true`；本机要 `--no-sandbox --disable-gpu --disable-software-rasterizer` + `app.disableHardwareAcceleration()` |
| 强制 `:hover` | CDP `CSS.forcePseudoState` 在本机沙箱挂起，改为从真实 stylesheet 克隆 `:hover` 规则成 `.force-hover` 类（特异性与伪类等价） |
| 主进程逻辑难测 | `typescript.transpileModule` + `Module._load` 钩子注入 electron / config / windows stub，跑纯 Node；加载 `ocr.ts` 要开 `esModuleInterop` |
| 启动就崩 | 宿主注入 `ELECTRON_RUN_AS_NODE`，用 `env -u` 或 `scripts/dev.mjs` 清理 |

### 2.9 「划词要等两秒」：把体感拆成三段来量

用户的描述只有一句「很慢」，但一条划词链路其实有三段成本，且**只有一段是网络**：

```
按下快捷键 → ① 取词 → ② 开窗 → ③ 翻译 → 出结果
```

| 段 | 原始实现 | 实测成本 | 处理 |
|---|---|---|---|
| ① 取词 | AX 读不到就模拟 Cmd+C，然后**固定 `delay(180)`** 再读剪贴板 | 全量固定 180ms + 两次 helper 进程 | 改 20ms 轮询、命中即走，上限 400ms |
| ② 开窗 | 失焦即 `destroy()`，下次划词重建 BrowserWindow + 加载 570KB JS + React 挂载 | 150–400ms，且会闪一下空白 | 改为隐藏复用 + 启动预热 |
| ③ 翻译 | 每次真实往返；Google 端点在国内 TLS 握手 0.5–1.5s | 0.7–1.8s | 会话缓存 + 并发去重 |

三个关键判断：

1. **不要凭感觉优化，先让链路自己报数。** 加了 `[hts] timing selection: select=42ms show=1ms translate=680ms total=723ms` 之后，"慢"才有主语。这条日志今天仍在，是排障入口。
2. **窗口成本被严重低估。** `destroy()` 看起来干净，但把渲染进程启动成本平摊到了每一次划词上；而划词是高频动作，"干净"要用 300ms 换。隐藏复用只多占 60–90MB。
3. **重叠而非相加。** 开窗与网络请求是并行的，所以 `total ≈ select + max(开窗, 网络)`。计时里 `show` 只量同步交接，真正的窗口启动时间由 `result.ts` 单独打点，避免高估。

缓存的两个反直觉点：**失败结果绝不能缓存**（否则一次限流会让这句话永远失败），**配置变更必须失效缓存**（否则用户改完模型看不到任何变化，会以为是设置没生效）。两者都写进了 `test:translate` 的第 17 组断言。

还没做的：**流式输出**。中继服务目前明确拒绝 `stream: true`（`sendError 400 stream_unsupported`），要把首字延迟从「整段生成完」压到「第一个 token」，客户端和中继都得改，属于 0.2 的功能而非 0.1.2 的补丁。

---

## 三、贯穿全项目的工程原则

1. **失败必须三路可见**：日志 + 通知 + 界面。任何「静默失败」都会被测成「功能没做」。
2. **默认值变更必须带迁移**：`config.json` 会覆盖代码，且迁移只跑一次、只动仍是旧默认的项。
3. **异步结果要有归属**：单调 token 丢弃过期推送，编辑中不被服务端覆盖。
4. **兜底要分场景**：可恢复故障（过载 / 限流 / 网络）才兜底，配置错误（400/401/403/404）必须原样暴露；无 VPN 场景绝不兜底到不可达的境外端点。
5. **装饰与原生控件隔离**：`<select>`、原生弹层、伪元素都不要承载自定义绘制。
6. **动效不能决定可见性**：`opacity:0` 起始态在无合成器环境会白屏，用 `@starting-style`。
8. **用户纠偏先对齐语义再改代码**：「不要弹出主界面」是定位问题，不是动画或时序问题。

---

## 四、已明确边界（未解决 / 未验证）

| 项 | 状态 |
|---|---|
| Windows 真机完整验证 | 未做。截图坐标换算、剪贴板取词回退路径需实机实测；mac 上交叉打 Windows 包需 wine |
| 代码签名 / 公证 | 未做。macOS 首次运行需手动授权，Windows 会触发 SmartScreen |
| dev 模式 Dock 右键应用名 | 来自 Electron 二进制，只有打包后才完全变 Hts |
| macOS AX 取词 | 对部分 Electron 应用无效，已用剪贴板哨兵回退覆盖 |
| `general.showDockIcon` 默认 true | 若用户希望顶部菜单栏完全不激活，需把默认值改 `false` / 设为 accessory，尚未做 |
| Vision 语言支持面 | 依赖 macOS 版本（本机 15.7.4 / revision 3 明确支持 ja/ko/fr/de/es/ru），低版本可能回落 tesseract |
| 自建服务 | 服务端部署与管理由服务提供方负责 |

---

配套文档：[《Hts 产品使用说明》](Hts产品使用说明.md) · [《Hts 产品的后续功能延展》](Hts产品的后续功能延展.md)

# Unbound 架构决策记录（ADR）与里程碑台账

---

## 架构决策记录（ADR）

### ADR-001：跨平台形态与技术栈（Capacitor + React + TypeScript + Vite）
- **决策**：采用 Capacitor 封装原生 iOS（16.6+）与 Android（API 29+）离线安装包，应用 ID 为 `app.unbound.story`；业务逻辑全量放在纯 TS `src/core/`，UI 使用 React + Vite。
- **理由**：双端共享 100% 领域逻辑与界面渲染，配合 `foliate-js` 复用成熟 EPUB 排版，并借助内部原生桥接插件补齐 WebView 在流式 HTTP、CORS、Keychain/Keystore、原生 SQLite 与私有文件存储上的短板。
- **状态**：已采纳（M0）。

### ADR-002：视觉气质、可扩展主题引擎与图标（方案 A：断线书页）
- **决策**：
  - 默认提供日间「素笺（Paper）」与夜间「松烟（Ink Night）」两套出版级配色（朱砂 `#B8432E` 主强调 + 青黛 `#2F5266` 辅助）；
  - 全部视觉参数（色板、字族、字号、行距、圆角、表面材质与自定义 CSS 注入）通过统一 `ThemeToken` + CSS Custom Properties 驱动，支持用户高度自定义及后续酒馆美化样式扩展；
  - App 主图标采用 **浅暖米纸底（`#F4F3EE`）× 纯平圆角陶朱红（`#A64B3A`）「未闭合 U 框 + 跃出翻页」极简符号**（与阅境保持姊妹级的东方极简平面质感，源文件位于 `public/icons/app-icon-source.jpg`）。
- **状态**：已采纳（M0）。

### ADR-003：自研内部原生插件 `UnboundBridge`（流式 SSE + 安全密钥库）
- **决策**：在 `native-plugins/unbound-bridge/` 维护自研 Capacitor 本地插件，而非依赖不支持流式的 `CapacitorHttp` 或碎片化社区插件：
  - **流式 HTTP/SSE**：
    - iOS：`URLSession.shared.bytes(for:)` 逐块推送至 JS，原生支持 Abort 取消，免受 WebView CORS 限制；`Info.plist` 仅启用 `NSAllowsLocalNetworking = true` 并附带 `NSLocalNetworkUsageDescription`。
    - Android：`HttpURLConnection` 后台线程逐块流式读取并回推 JS，支持取消；`network_security_config.xml` 允许局域网明文连接。
    - Web Dev：Vite 本地中间件 `/__dev_proxy` 转发并原样 `pipe` 流式响应，保持同源无 CORS。
  - **安全存储**：iOS Keychain Services / Android KeyStore（AES-GCM 加密封装于私有 Preferences），Web Dev 使用独立前缀隔离存储并显式标明仅限开发态。
  - **端点策略**：`core/net/endpointPolicy.ts` 规范化 URL，对明文 HTTP 端点实行显式确认绑定与空令牌支持，改址不跨端点带走旧 Key。
- **状态**：已采纳（M0）。

### ADR-004：本地持久化抽象（SQLite + Filesystem + Web 开发适配）
- **决策**：
  - 在 `src/core/ports/` 定义 `StoragePort` 与 `FilePort`；
  - 真机端（`src/adapters/capacitor/`）对接 `@capacitor-community/sqlite` 与 `@capacitor/filesystem`（`Directory.Data`）；
  - Windows 浏览器开发态（`src/adapters/web/`）自动切换至 IndexedDB 适配层，保障毫秒级 HMR 与零阻塞 Playwright E2E。
- **状态**：已采纳（M0）。

### ADR-005：完全开放的酒馆生态兼容与零人为业务上限
- **决策**：
  - M1 原生完整兼容 SillyTavern 预设、角色卡 V1/V2/V3（JSON/PNG）、世界书、正则、快捷回复与 `.jsonl` 聊天记录（自动剥离连接凭据，保留所有未知扩展字段原样透传）；
  - M2 支持导入阅境开放包（`yuejing.production.v1` / `yuejing.world.v1`）并推出未完开放归档（`unbound.archive.v1` JSON/ZIP，永不包含 API Key）；
  - 明确不直接读取阅境内部 GRDB `.sqlite` 或 iOS Keychain；
  - 严禁一切非安全红线的人为字数、回合数、文件大小或字段白名单限制。
- **状态**：已采纳（M0）。

### ADR-006：M1 阅读器边界（TXT + `foliate-js` EPUB + 一键入戏）
- **决策**：M1 实现纯 TS 高速 TXT 断章阅读 + `foliate-js` 轻量 EPUB 阅读（目录、翻页/滚动、基础排版与主题同步、进度保存）+ 任意阅读位置一键携带已读水位进入未完剧场；听书、自动滚屏、复杂划线社区等留作后续扩展。
- **状态**：已采纳（M0）。

### ADR-007：全链路构建与测试策略
- **决策**：不因轻量化而妥协工具链效率。Windows 本地具备完整 `typecheck + Vitest + Vite build + Playwright E2E`，并补齐本地 Android JDK/SDK 构建能力；同时在 GitHub Actions 配置免费双端流水线（Ubuntu 校验并打 Android APK，macOS 打 iOS 未签名 arm64 IPA）。
- **状态**：已采纳（M0）。

---

## 里程碑台账

| 里程碑 | 目标范围 | 状态 |
| :--- | :--- | :--- |
| **M0** | 治理文档、可扩展主题与方案 A 图标、Vite/React/TS/Capacitor 骨架、`UnboundBridge`（原生 SSE + 安全存储）、SQLite/FS 抽象、Android/iOS 原生工程与双端 CI、本地全量校验与本地 Android APK 出包 | 本地与 Android 出包完成（待推送 GitHub 跑 iOS 云端 IPA + 真机实测） |
| **M1** | 本地 TXT/EPUB（`foliate-js`）轻量阅读器 + 一键入戏 + OpenAI/Gemini 流式与备用路由 + 完整酒馆预设/角色卡/世界书/正则/变量 + 沙盒 iframe 卡片 + 稳定滚动与存档 | 本地验证与 Android APK 出包完成（待推送 GitHub 跑 iOS 云端 IPA + 双端真机实测） |
| **M2** | 原著双跳语义召回 + 分支连续记忆账本与无损修复 + 交互式分支回溯树 + 通用世界观角色档案与外貌防 OOC 锁定 + 内联命运因果骰子 + 零 OOC 电影导演生图与定妆照（`Directory.Data` 本地压缩画廊）+ `unbound.archive.v1` JSON/ZIP 零密钥归档与阅境开放包导入 | 本地全量验证 + Android 12 模拟器 7/7 真原生 E2E + 本地 Android APK 出包完成（待里程碑推送 iOS 云端 IPA + 真机实测） |
| **M3** | 书内搜正文与「回到搜索前」+ 去重文字锚点书签 + 酒馆主题扩展 JSON 导入/导出 + AltStore/SideStore 官方订阅源与双端安装指南 + GitHub Releases 双端自动发包（v0.3.0） | 本地全量验证 + Android 12 模拟器 8/8 真原生 E2E + 本地 Android APK 出包完成，正在推送触发双端云端构建与 Release |

---

## M0 实测验证台账（2026-12-20）

1. **本地验证通过**：
   - `npm run typecheck`：退出码 0（含 `unbound-bridge` 插件与主工程 `tsc --noEmit`）。
   - `npm run test:unit`：Vitest 3 文件 / 9 用例全部通过（SSE 任意分片与 480 KB 大块无截断解析、端点规范化与明文确认隔离、可扩展主题与自定义 CSS 变量）。
   - `npm run build`：Vite 8.4.4 生产构建通过。
   - `npm run test:e2e`：Playwright 真实 Chromium 通过（主题切换 + 自定义 CSS 注入 + IndexedDB 刷新持久化 + 存储/文件/密钥库往返 + 真实多块 SSE 流式输出 + 上滑回看防跳屏 + 零控制台报错）。
   - 架构自检：已对 `src/` 与 `native-plugins/` 扫描确认无人为业务截断上限或严格字段白名单；`d:\ai项目\YueJing` 未做任何修改。
2. **本地出包成功（Android）**：
   - 已在 `D:\DevTools\jdk-21` 与 `D:\DevTools\android-sdk` 补齐本地 JDK 21 + Android SDK 36，`npm run build:android:local`（432 Gradle tasks）退出码 0。
   - 产物：`android/app/build/outputs/apk/debug/app-debug.apk`（21,061,167 字节，SHA-256 `8A524FAD7ACE688EDDD29D7E97BACCA6A67A47287EEBDF68C0BC462E99DDA244`）与 `app-release-unsigned.apk`（18,741,288 字节）。
   - `aapt2` 与 APK 解包核验：`package='app.unbound.story'`、`versionName='0.1.0'`、`minSdkVersion='29'`、`targetSdkVersion='36'`、`application-label='未完'`、`app/unbound/bridge/UnboundBridgePlugin` 已编入 `classes8.dex`、`network_security_config.xml` 与方案 A 图标资源均存在。
3. **尚未完成项（诚实边界）**：
   - **iOS 云端出包**：iOS SPM 工程（`IPHONEOS_DEPLOYMENT_TARGET=16.6`、`NSAllowsLocalNetworking=true`、`UnboundBridge` Swift 包、1024×1024 方案 A 图标）及 `.github/workflows/ci-build.yml`（`macos-26`）已就绪，需推送至 GitHub 仓库后触发首次云端 macOS 编译与 IPA 校验。
   - **真机实测**：Android 手机与 iPhone 13（iOS 16.6.1）真机安装与局域网流式实测尚未进行。


---

## M1 实测验证台账（2026-12-20）

1. **本地验证通过（全部退出码 0）**：
   - `npm run typecheck`：退出码 0（含 `unbound-bridge` 插件与全仓 `tsc --noEmit`）。
   - `npm run test:unit`：Vitest 6 文件 / 19 用例全绿（覆盖 TXT UTF-8/BOM/UTF-16LE/GB18030 解码与防剧透水位摘录、酒馆预设凭据剥离与未知字段透传、PNG `ccv3`/`chara` 角色卡解析与内嵌世界书/正则、605 条世界书无上限扫描与主次关键词/正则逻辑、display/prompt 双模式正则管线、酒馆宏与变量读写、`.jsonl` 往返、OpenAI/Gemini 协议构造与自动备用路由切换、HTML 前端卡片与 `<think>` 分离）。
   - `npm run build`：Vite 8.4.4 生产构建通过（75 模块，`foliate-js` 自动按需拆包）。
   - `npm run test:e2e`：Playwright 真实 Chromium 2 套 E2E 全绿（TXT 导入→阅读器目录切章→一键入戏带原著水位、酒馆 V2 角色卡导入→`<iframe sandbox="allow-scripts">` 严格零宿主越权隔离 `ISOLATED_OK` + 白名单 `UnboundCardBridge` 预填草稿与变量同步、刷新持久化、主题/自定义 CSS、存储/密钥库往返、多块真实 SSE 流式与上滑防跳屏）。
   - 无上限审计：全仓扫描确认仅存字节单位换算，零人为业务截断上限；`d:\ai项目\YueJing` 保持只读未改动。
2. **本地出包成功（Android M1 APK）**：
   - `npm run cap:sync` + `npm run build:android:local`（432 任务）通过。
   - 产物：`android/app/build/outputs/apk/debug/app-debug.apk`（21,435,182 字节，SHA-256 `E9081F0693D67D3D976BE5493C8A6EEDC3A3BF347BEC3F35461CB241B1F89A93`）与 `app-release-unsigned.apk`（19,048,509 字节，SHA-256 `BFF0677C2018ED6CCB2FDE20493A75E1881C5602C3B2ABDED33E7CFF2DB84EE6`）。
3. **尚未完成项（诚实边界）**：
   - **iOS 云端出包**：M1 产物已 `cap sync` 同步至 `ios/`，仍待推送 GitHub 仓库触发 `macos-26` 云端编译产出 `Unbound-unsigned.ipa`。
   - **真机实测**：Android 手机与 iPhone 13（iOS 16.6.1）真机安装、真实 EPUB `foliate-js` 触屏翻页、局域网反代与云端真实模型实测尚未执行。


---

## Slice 1 实测验证台账（Soft Editorial UI + 酒馆实战打磨，2026-12-20）

1. **治理承袭**：已将阅境《产品宪章》与 16 条核心原则 + 收尾十项自检落盘至 `docs/PRODUCT_CHARTER.md` 与 `AGENTS.md`，并固化 Android 优先极速闭环工作流。
2. **本地验证通过（全部退出码 0）**：
   - `npm run typecheck`：通过。
   - `npm run test:unit`：Vitest 7 文件 / 22 用例全绿（新增 `slice1TavernUx.test.ts` 覆盖行动建议草稿防覆盖与空白前缀保留、ST Quick Reply v2 宽容导入与凭据剥离、预设条目开关排序及纯酒馆模式隔离原著注入）。
   - `npm run build`：Vite 生产构建通过（77 模块，130ms）。
   - `npm run test:e2e`：Playwright 真实 Chromium 6 套 E2E 全绿（4.9s），含 390×844 手机视口下未配模型写草稿 + 建议安全追加 + 快捷回复 + 预设条目开关 + 纯酒馆模式持久化、沉浸式阅读浮层点按隐藏/唤出、长发票无缝跨章阅读、沙盒 iframe 零越权隔离与流式防跳屏。
3. **本地出包成功（Android Slice 1 APK）**：
   - `android/app/build/outputs/apk/debug/app-debug.apk`（21,435,182 字节，SHA-256 `650A393A3D259187AA7FD4F3C434C2FEB451EAA913F7F9336B44FE7C987C5C09`）
   - `android/app/build/outputs/apk/release/app-release-unsigned.apk`（19,055,485 字节，SHA-256 `0654F44D4A5F1C1E5F054952A635A5F2704999949C6381EF224F67C5CA5B8799`）
4. **诚实边界**：
   - 按 Android 优先工作流，本切片未推送 GitHub 触发云端 iOS 编译；
   - Android 真机实测（OPPO A72 5G）尚待用户覆盖安装核验。

### 回归教训：Android 12 WebView / iOS 16.6 Safari 兼容与 EPUB 排版修复（2026-12-20）
- **现象**：
  1. OPPO A72 5G（Android 12）打开本地 EPUB《神秘复苏》时 `foliate-js/epub.js` 抛 `Object.groupBy is not a function`（iOS 16.6 Safari 16.6 同样缺失 `Object.groupBy` / `Map.groupBy`，这两项仅在 Chrome 117 / Safari 17.4 原生提供）。
  2. 旧版阅读器悬浮栏使用了 `background: color-mix(...)`，在 Chromium < 111 的 Android 12 WebView 上触发 CSS Custom Property IACVT（Invalid At Computed-Value Time），导致回退声明失效、悬浮栏退化为完全透明并与正文重叠。
  3. 旧版 EPUB 长卷模式仅提取 `body.innerHTML`，丢弃了 EPUB `<head>` 中的原书作者 CSS 样式表，导致居中标题、右对齐题记与首行缩进失效。
- **修复**：
  1. 新增 [src/app/polyfills.ts](file:///d:/ai项目/Unbound/src/app/polyfills.ts) 在应用最入口补齐 ES2022–ES2024 运行时垫片（`Object.groupBy` / `Map.groupBy` / `Object.hasOwn` / `Array.prototype.at/findLast/findLastIndex/toSorted/toReversed` / `String.prototype.at` / `Promise.withResolvers`）；`vite.config.ts` 设 `build.target: ['es2020', 'chrome89', 'safari16']`。
  2. 移除 `styles.css` 中全部 `color-mix()`，阅读器默认以无遮挡纯净模式进入，底部使用不遮挡正文的独立底栏（`.ub-reader-footer-bar`），唤出 HUD 时顶部/底部浮层均为 100% 不透明实底纸色（`--ub-bg-elevated`）。
  3. EPUB 连续长卷升级为 `EpubReceiptSectionFrame`：每章通过 `foliate-js` 的 `section.load()` Blob URL 渲染在自动高度无缝 `<iframe>` 中，完整保留原书作者 CSS、居中/右对齐、缩进、内嵌字体与插图。
- **本地 Android 12 模拟器真原生 E2E 回归套件（`npm run test:android:emu`）**：
  - 在 `D:\DevTools\android-sdk` 配齐硬件加速（WHPX）Android 12（API 31, `unbound_api31`, WebView `91.0.4472.114`）模拟器，并建立完整真原生 E2E 回归套件 [tests/android-emu/run-android-emu-e2e.mjs](file:///d:/ai项目/Unbound/tests/android-emu/run-android-emu-e2e.mjs) + [scripts/test-android-emu.ps1](file:///d:/ai项目/Unbound/scripts/test-android-emu.ps1)，已在 [AGENTS.md](file:///d:/ai项目/Unbound/AGENTS.md) 固化为发包前门禁（四层诚实验证口径）。
  - **首跑即捕获真实竞态缺陷并修复**：`SettingsView.tsx` 中 `runStorageSelfTest` 曾在 `vaultInfo` 尚未异步返回前误显示 `Vault(unknown)`；已改为 `const info = vaultInfo ?? (await runtime.vault.getInfo())`，彻底消除竞态并重打 APK。
- **分层验证记录**：
  - **本地自动化验证通过**：`npm run typecheck` + `Vitest` 8 文件 / 24 用例全绿 + `Vite` 生产构建 + `Playwright` 6/6 E2E 全绿。
  - **Android 12 模拟器真原生 E2E 回归通过（5/5 全绿，WebView `91.0.4472.114`，1m28s）**：
    1. `Native SQLite + Filesystem + AndroidKeyStore & WebView 91 Polyfills`：`Storage(capacitor-sqlite) + Files(capacitor-filesystem) + Vault(android-keystore) 往返一致`。
    2. `Mobile Bottom Dock Pinning, Opaque Surfaces & Tall Page Scrolling`：`dockBottom=799/799`、不透明底栏、`settingsScrollTop=674`。
    3. `Styled EPUB Author CSS, Clean Reading Mode, Opaque HUD & Canon Handoff`：`h1=center`、`epigraph=right`、`indent=36px`、纯净无遮挡阅读、不透明实底 HUD（`rgb(252, 249, 243)`）、一键带原著水位入戏。
    4. `Real Java UnboundBridge LAN HTTP SSE, KeyStore Auth, Sandboxed Card & Stream Abort`：经 `http://10.0.2.2:<port>/v1` 实测未勾选明文确认前拦截、AndroidKeyStore 凭据往返 `/models` 与 `/chat/completions`（`modelsHits=1, chatHits=2`）、真 Java 流式 6 分片回传、沙盒 `<iframe sandbox="allow-scripts">` 零宿主越权隔离 + `UnboundCardBridge.setVar` 写回会话变量、以及慢流中途 `中止` 不破坏既有正文。
    5. `Zero Unhandled JS Runtime Exceptions` & `logcat` 零致命报错，4 张真模拟器截图均已目视核验。
  - **本地出包成功（Android）**：`app-debug.apk`（SHA-256 `A0351C5B449A3B204D4109AAD635AF923194F6807D302C321219401CA18AFE8D`）与 `app-release-unsigned.apk`（SHA-256 `D92D4063BA7D1C25E5F3D553DC82D992691F86F04E9FDA71965E1E7264A675F9`）。
  - **真机实测（OPPO A72 5G）**：待用户覆盖安装最新 APK 核验《神秘复苏》实机阅读观感。

---

## Slice 2 实测验证台账（原著防剧透双跳召回 + 分支连续记忆账本与无损修复 + 交互式分支回溯树，2026-12-21）

1. **核心模块（纯 TS，零 React/DOM/Capacitor 依赖，零人为上限）**：
   - [src/core/theater/canonRecall.ts](file:///d:/ai项目/Unbound/src/core/theater/canonRecall.ts)：离线 512 维哈希字/二元向量余弦 + 关键词桥接的**防剧透双跳原著召回**（严格按 `maxChapterIndex` 截断未读章节，绝不剧透）及本分支逐字重逢旧引文召回。
   - [src/core/theater/memoryLedger.ts](file:///d:/ai项目/Unbound/src/core/theater/memoryLedger.ts)：**正文先落盘、派生记忆独立提交**的连续记忆账本；流式隐藏 `<UB_MEMORY_V1>`/`<YJ_MEMORY_V1>` 协议尾标；严格原文逐字证据校验（拒绝对白引号内传闻、否定/假设与漏报 `[]`）；按**原幕次升序**投影现状而非补记时间；坏清单/失败保留正文与待办，支持免费本地恢复与**先透明预览（端点/模型/明文提示/完整消息）再由用户显式确认**的单幕模型补记。
   - [src/core/theater/branchGraph.ts](file:///d:/ai项目/Unbound/src/core/theater/branchGraph.ts)：任意幕次纯本地零调用非破坏性分叉（同步切片记忆账本、原分支零改动）、防环分支家族树与父子分支事实差异对比。
   - 独立开关：`原著防剧透双跳召回`、`分支连续记忆账本` 可独立开关，开启 `纯酒馆模式` 时自动全部旁路，100% 尊重原版预设与角色卡。
2. **本地自动化验证通过（全部退出码 0）**：
   - `npm run typecheck`：通过；`src/core/` 分层纯净度与零人为上限自检通过。
   - `npm run test:unit`：Vitest **9 文件 / 29 用例**全绿（新增 [slice2RecallMemoryBranch.test.ts](file:///d:/ai项目/Unbound/tests/unit/slice2RecallMemoryBranch.test.ts)，含同书两局经 10 轮填充后于请求边界检验分支隔离、原幕次投影压倒晚补记时间、防剧透二跳召回、坏 JSON 保正文与混合对白传闻防护、纯酒馆模式零注入）。
   - `npm run build`：Vite 生产构建通过（91 模块）。
   - `npm run test:e2e`：Playwright **7/7 用例**全绿（19.2s），新增 [slice2-recall-memory-branch.spec.ts](file:///d:/ai项目/Unbound/tests/e2e/slice2-recall-memory-branch.spec.ts) 全链路实测 390×844 手机视口下 3 章 TXT 防剧透二跳召回、坏 JSON 刷新保正文、预览零发送→确认模型补记、零调用分叉与父子事实差异对比。
3. **Android 12 模拟器真原生 E2E 通过（6/6 全绿，WebView `91.0.4472.114`，55s）**：
   - 新增 Case 5（`Slice 2: Lossless Memory Pending, Explicit Repair Preview & Local Branch Fork`）在真原生 SQLite + Java `UnboundBridge` 上实测通过：`pending->repaired(铜钥匙→阿宁), branchTree=2 nodes, zeroModelFork=OK`，`logcat` 零致命报错，真模拟器截图已目视审查。
4. **本地出包成功（Android Slice 2 APK）**：
   - Debug APK：`android/app/build/outputs/apk/debug/app-debug.apk`（SHA-256 `431E5E6133334DA0ACE0148057411BA1BCDE75941219A335C28B8B594DC66C7F`）
   - Release 未签名 APK：`android/app/build/outputs/apk/release/app-release-unsigned.apk`（SHA-256 `112AC42D13EBF20728E99ABBE4395B0A7EE0616E255523F7AEA288B916B01CD7`）
5. **真机实测与 iOS 口径（诚实边界）**：
   - 按 Android 优先闭环，本次未推送 GitHub 触发云端 iOS 编译；
   - **OPPO A72 5G 真机实测**尚待用户覆盖安装验证。

---

## M2 全量收官台账（Slices 3 + 4 + 5：角色档案/命运骰子/零 OOC 导演生图/开放归档互通，2026-12-21）

1. **新增核心纯 TS 模块（零 React/DOM/Capacitor 依赖，零人为上限）**：
   - **Slice 3**：[src/core/theater/castDossier.ts](file:///d:/ai项目/Unbound/src/core/theater/castDossier.ts)（通用世界观角色档案、外貌/穿搭防 OOC 锁定、人物关系网、扮演/对话/旁观互动模式）与 [src/core/theater/fateDice.ts](file:///d:/ai项目/Unbound/src/core/theater/fateDice.ts)（单次合并 0 额外请求命运因果骰子、弹性防连顺/防连崩动量、日常过渡 `calm` 保护、8..16 幕随机冷却稀缺机缘窗口）；`pureTavernMode` 开启时自动完全旁路。
   - **Slice 4**：[src/core/theater/cinemaDirector.ts](file:///d:/ai项目/Unbound/src/core/theater/cinemaDirector.ts) + [src/ui/utils/imageCompress.ts](file:///d:/ai项目/Unbound/src/ui/utils/imageCompress.ts)（`fragment`/`scene`/`throughMoment` 三档原文范围、在场/锁定外貌穿搭零 OOC 导演分镜与角色定妆照、经 `StreamHttpPort` 无 CORS 请求 `/images/generations`、Canvas 压缩后存入 `Directory.Data` 本地画廊，生图失败绝不影响已保存正文）。
   - **Slice 5**：[src/core/archive/simpleZip.ts](file:///d:/ai项目/Unbound/src/core/archive/simpleZip.ts) + [src/core/archive/openArchive.ts](file:///d:/ai项目/Unbound/src/core/archive/openArchive.ts)（`unbound.archive.v1` JSON & 含本地画廊图 ZIP 导出/导入，强制剥离所有凭据字段且永不含 API Key；兼容导入阅境 `yuejing.production.v1` / `yuejing.world.v1` 开放包并自动转换为可用预设）。
2. **本地自动化验证通过（全部退出码 0）**：
   - `npm run typecheck`：通过（`src/core/` 分层纯净度、零 `color-mix`、零人为上限审计全部通过）。
   - `npm run test:unit`：Vitest **10 文件 / 33 用例**全绿（新增 [slice345GameplayAndArchive.test.ts](file:///d:/ai项目/Unbound/tests/unit/slice345GameplayAndArchive.test.ts)）。
   - `npm run build`：Vite 生产构建通过（97 模块，215ms）。
   - `npm run test:e2e`：Playwright **8/8 用例**全绿（6.5s，新增 [slice345-cast-fate-cinema-archive.spec.ts](file:///d:/ai项目/Unbound/tests/e2e/slice345-cast-fate-cinema-archive.spec.ts)）。
3. **Android 12 模拟器真原生 E2E 通过（7/7 全绿，WebView `91.0.4472.114`，总耗时 1m26s 含编包）**：
   - 新增 Case 6（`Slices 3/4/5: Cast Lock, Inline Fate Dice, Native Cinema Shot & YueJing Open Import`）在真原生 SQLite + `Directory.Data` + Java `UnboundBridge` 上实测通过：`fate=🌿 失中得机（因果偏折 -2）, imageHits=1, yjImport=OK`，`logcat` 零致命报错，真模拟器截图 `06-slice34-cinema-fate.png` 已目视审查通过。
4. **本地出包成功（Android M2 全功能 APK）**：
   - Debug APK：`android/app/build/outputs/apk/debug/app-debug.apk`（SHA-256 `2E05A7CEFA92EB756B46DA41B2E9474EF7CBEB612B668BCE2ED9B5E9FC8E07F1`）
   - Release 未签名 APK：`android/app/build/outputs/apk/release/app-release-unsigned.apk`（SHA-256 `14169D35B9006F231170AC028B8CA26646802AC4D77081209943D60B50C9AF85`）
5. **诚实边界（待确认项）**：
   - 已达到 **M2 完整阶段里程碑**；按 Android 优先纪律，暂未擅自推送 GitHub 触发云端 iOS 编译（待主人确认是否现在推送打一版双端 M2 包 / iOS 未签名 IPA）；
   - OPPO A72 5G 与 iPhone 13 真机实测待后续上机核验。

---

## M3 实测验证台账（0.3.0 / Build 3：书内搜索与锚点书签 + 酒馆主题扩展 + AltStore 订阅源，2026-12-21）

1. **新增功能与文档**：
   - [src/core/books/readerSearchBookmarks.ts](file:///d:/ai项目/Unbound/src/core/books/readerSearchBookmarks.ts) + [BookReaderView.tsx](file:///d:/ai项目/Unbound/src/ui/reader/BookReaderView.tsx)：书内字面非重叠正文搜索（精确 `hasMore` 100/101 判定，搜索与关面板不改进度）、首次跳转采样「回到搜索前」原点、以及独立于阅读进度的去重文字锚点书签（`目录 / 书签 / 搜正文` 三页签面板）。
   - [src/core/theme/stThemeImport.ts](file:///d:/ai项目/Unbound/src/core/theme/stThemeImport.ts) + [SettingsView.tsx](file:///d:/ai项目/Unbound/src/ui/settings/SettingsView.tsx)：宽容导入 SillyTavern 主题 JSON（色板 + `custom_css`）与导出/导入 `unbound.theme.v1` 主题包。
   - [docs/altstore-source.json](file:///d:/ai项目/Unbound/docs/altstore-source.json)、[docs/INSTALL_GUIDE.md](file:///d:/ai项目/Unbound/docs/INSTALL_GUIDE.md) 及 [.github/workflows/ci-build.yml](file:///d:/ai项目/Unbound/.github/workflows/ci-build.yml) `v*` tag 自动发布双端 GitHub Release（`Unbound-debug.apk` / `Unbound-release-unsigned.apk` / `Unbound-unsigned.ipa`）。
2. **本地自动化验证通过（退出码 0）**：
   - `npm run typecheck`：通过（`src/core/` 分层纯净度与零 `color-mix` 审计全绿）。
   - `npm run test:unit`：Vitest **11 文件 / 37 用例**全绿（新增 [m3ReaderSearchThemeAltstore.test.ts](file:///d:/ai项目/Unbound/tests/unit/m3ReaderSearchThemeAltstore.test.ts)）。
   - `npm run build`：Vite 生产构建通过（99 模块，393ms）。
   - `npm run test:e2e`：Playwright **9/9 用例**全绿（8.2s，新增 [m3-reader-search-bookmarks-theme.spec.ts](file:///d:/ai项目/Unbound/tests/e2e/m3-reader-search-bookmarks-theme.spec.ts)）。
3. **Android 12 模拟器真原生 E2E 通过（8/8 全绿，WebView `91.0.4472.114`）**：
   - 新增 Case 7 实测通过：`stTheme=OK, bmDedup=1, searchJump=Ch2->ReturnCh1`，`logcat` 零致命报错。
4. **本地出包成功（Android 0.3.0 / versionCode 3）**：
   - `aapt2` 核验：`package='app.unbound.story' versionCode='3' versionName='0.3.0' minSdkVersion='29' targetSdkVersion='36' application-label='未完'`。
   - Debug APK：`android/app/build/outputs/apk/debug/app-debug.apk`（SHA-256 `29201903AC623CD122969743F4DB0D3F6F9D6023CBE40F5718345E02DB48F530`）
   - Release 未签名 APK：`android/app/build/outputs/apk/release/app-release-unsigned.apk`（SHA-256 `AD4F2ECEAE0947A17A74FAB2E63DF958D1B45482474049CCB821EBB89384FE39`）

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
| **M2** | 原著双跳语义召回 + 命运因果判定 + 角色档案与定妆照 + 零 OOC 导演生图 + 分支回溯 + `unbound.archive.v1` 与阅境开放包导入 | 计划中 |
| **M3** | 新玩法扩展 + 酒馆美化样式深度对接 + AltStore/SideStore 订阅源与安装文档 | 计划中 |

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

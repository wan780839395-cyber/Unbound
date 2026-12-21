# 未完（Unbound）

> 每本原著，在你手里都未完待续，不受既定命运束缚。

纯离线双端原生安装包（Android 10+ APK & iOS 16.6+ 未签名 arm64 IPA），`app.unbound.story`。

## 工程规范与安装文档
- 最高工程铁律：[AGENTS.md](AGENTS.md)
- 产品宪章：[docs/PRODUCT_CHARTER.md](docs/PRODUCT_CHARTER.md)
- 架构决策与里程碑台账：[docs/DECISIONS.md](docs/DECISIONS.md)
- 双端免费安装指南（Android APK / iOS SideStore & AltStore）：[docs/INSTALL_GUIDE.md](docs/INSTALL_GUIDE.md)
- AltStore / SideStore 官方订阅源：[docs/altstore-source.json](docs/altstore-source.json)

## 常用本地命令

```bash
npm run dev                 # Windows 本地热重载（含同源流式 /__dev_proxy 与 /__dev_mock_sse）
npm run typecheck           # 编译 UnboundBridge 并执行全仓 TypeScript 检查
npm run test:unit           # 运行 Vitest 纯领域引擎单测
npm run build               # 生产构建
npm run test:e2e            # Playwright 真实 Chromium E2E（含主题持久化、存储与真实流式 SSE）
npm run icons:generate      # 从方案 A 矢量图标重新生成 iOS / Android 原生图标资产
npm run cap:sync            # 同步前端产物与插件到 android/ 和 ios/
npm run build:android:local # Windows 本地一键构建 Android Debug & Release APK
npm run test:android:emu    # Android 12 模拟器真原生 E2E 回归（SQLite/KeyStore/WebView 91 EPUB/Java UnboundBridge 局域网 SSE）
```

## 诚实验证口径
- **本地验证通过** ≠ **Android 12 模拟器通过** ≠ **出包成功** ≠ **真机实测通过**。
- 每次里程碑验收均明确区分四层证据，不夸大、不混同。

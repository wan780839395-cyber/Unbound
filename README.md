# 未完（Unbound）

> 每本原著，在你手里都未完待续，不受既定命运束缚。

纯离线双端原生安装包（Android 10+ APK & iOS 16.6+ 未签名 arm64 IPA），`app.unbound.story`。

## 工程规范与架构决策
- 最高工程铁律：[AGENTS.md](AGENTS.md)
- 架构决策与里程碑台账：[docs/DECISIONS.md](docs/DECISIONS.md)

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
```

## 诚实验证口径
- **本地验证通过** ≠ **云端出包成功** ≠ **真机实测通过**。
- 每次里程碑验收均明确区分三层证据，不夸大、不混同。

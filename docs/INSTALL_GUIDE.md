# 未完（Unbound）双端零成本安装与更新指南

未完（`app.unbound.story`）是一款纯离线跨平台原生应用，与旧版阅境（`dev.yuejing.app`）完全隔离，可同机共存；所有书籍、存档、画廊图与 API Key 均保存在你的设备本地，不经过任何第三方云后端。

---

## 一、Android 安装与更新（Android 10+ / API 29+）

1. **获取安装包**：
   - 在 GitHub Actions 最新构建记录中下载 `unbound-android-apk` 产物里的 **`Unbound-debug.apk`**（或 Release 页的 APK）；
   - 如在 Windows 本机自建，运行 `npm run build:android:local`，产物位于 `android/app/build/outputs/apk/debug/app-debug.apk`。
2. **安装与覆盖升级**：
   - 传至手机直接点击安装（首次需允许「安装未知应用」）；
   - 后续升级直接覆盖安装同签名 APK，**原生 SQLite 书库、阅读进度、存档与 AndroidKeyStore 密钥会自动保留**。
3. **连接电脑局域网反代（如本地 LLM / 公益反代）**：
   - 手机与电脑连在同一 Wi-Fi；
   - 在「设置 → 模型路线」填入 `http://<电脑局域网IP>:<端口>/v1`（例如 `http://192.168.1.8:8080/v1`），勾选明文局域网确认提示即可直连，原生 Java `UnboundBridge` 自动绕过 WebView CORS 并支持真正逐块 SSE 流式输出。

---

## 二、iOS 安装与更新（iOS 16.6+，重点兼容 iPhone 13 iOS 16.6.1）

无需购买 Apple \$99 开发者账号，推荐使用免费自签工具安装未签名 arm64 IPA：

### 方式 A：SideStore / AltStore 订阅源一键安装（推荐，可后续无电脑自动续签）
1. 在手机安装好 **SideStore**（推荐）或 **AltStore**；
2. 打开 `Sources（源）` → 右上角 `+` → 粘贴未完官方订阅源地址：
   ```text
   https://raw.githubusercontent.com/wan780839395-cyber/Unbound/main/docs/altstore-source.json
   ```
3. 添加后在列表点击 **「未完 Unbound」→ 免费安装**；
4. 首次打开前在 `系统设置 → 通用 → VPN 与设备管理` 中信任你的 Apple ID 证书即可。

### 方式 B：手动下载未签名 IPA（GitHub Actions / TrollStore / 巨魔 / 爱思）
1. 在 GitHub Actions 最新绿灯构建中下载 `unbound-ios-unsigned-ipa`，解压得到 **`Unbound-unsigned.ipa`**；
2. 若设备支持 **TrollStore（如 iOS 16.6.1）**，直接分享到 TrollStore 永久免签安装；否则导入 SideStore / AltStore / Sideloadly 自签安装。
3. **局域网明文 HTTP 权限**：
   - 首次连接局域网反代时，iOS 会弹出「未完想要查找并连接到本地网络上的设备」，请点击 **允许**（依赖 `NSAllowsLocalNetworking = true`）；
   - 请填写电脑的局域网 IP（如 `http://192.168.1.8:8080/v1`），不要填 `127.0.0.1`（在手机上指向手机自己）。

---

## 三、数据迁移与备份（零 API Key）

- 在任意端打开 **「设置 → 开放归档互通」**：
  - 点 **「导出开放归档 (.json)」** 或 **「导出便携包 (.zip)」**（包含本地画廊图片）；
  - 导出包自动剥离所有 API Key 与密钥凭据，可安全跨 Android / iOS / Windows 互传；
  - 也支持直接导入阅境 1.0 导出的 `yuejing.production.v1` / `yuejing.world.v1` 开放包。

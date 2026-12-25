# Changelog

## 0.2.29 — 2026-12-25

- 客户端身份对齐官方桌面端 1.3.7：聊天请求使用 `@raccoon/office-desktop` / `desktop-windows-x64` / `v1.3.7` / `official`；普通原生 API 独立使用 `raccoon-work` / OS-only platform / 裸 `1.3.7` / `X-Client-Page: background`，不再混用 chat 身份。
- 掉登录修复：IAM token 不再走 legacy refresh；`user_info` 返回 `200901` 时调用 `/api/web/auth/v1/iam/confirm` 并用同一 bearer 重试一次；IAM 登录码交换接受无 refresh token；legacy refresh 升级为 IAM 后清空旧 refresh；保留 refresh 的 Authorization Bearer。
- `raccoon.test.mjs` 159 pass / 0 fail（863 expect）；插件全套 300 pass / 0 fail。

## 0.2.28 — 2026-12-25

- 自动领取改为 Android Chrome 手机档案：每次 `launchPersistentContext` 新建一次性临时 profile，领取结束即删除；UA、视口、触屏与 CDP 客户端提示保持一致。手动验证小窗不变。

## 0.2.27 — 2026-12-18

- 非聊天 API（usage / bills / user_info / model_catalog / setting_info / onboarding）补官方桌面端客户端身份头 `x-client-*`，避免被判「非官方客户端」触发 429 + 200109。
- `apiGetJson` 的额外头按大小写不敏感覆盖（mobileHeaders 的 app-android 不再被桌面头拼接）。

## 0.2.26 — 2026-12-17

- 登录续期对齐官方客户端 1.3.3：`POST /api/web/auth/v1/refresh` 带 `Authorization: Bearer <accessToken>`；业务码 200009 归入未授权；客户端版本 1.3.3。
- 显示名 / 包名改回 商汤小浣熊 · @magpie-community/opencode-raccoon-auth。

## 0.2.25

- kupa 基线：每日积分自动领取（headless 浏览器 + 阿里云验证码）、Cliproxy 出口、积分看板、首登奖励。

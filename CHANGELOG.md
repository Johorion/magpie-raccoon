# Changelog

## 0.2.27 — 2026-12-18

- 非聊天 API（usage / bills / user_info / model_catalog / setting_info / onboarding）补官方桌面端客户端身份头 `x-client-*`，避免被判「非官方客户端」触发 429 + 200109。
- `apiGetJson` 的额外头按大小写不敏感覆盖（mobileHeaders 的 app-android 不再被桌面头拼接）。

## 0.2.26 — 2026-12-17

- 登录续期对齐官方客户端 1.3.3：`POST /api/web/auth/v1/refresh` 带 `Authorization: Bearer <accessToken>`；业务码 200009 归入未授权；客户端版本 1.3.3。
- 显示名 / 包名改回 商汤小浣熊 · @magpie-community/opencode-raccoon-auth。

## 0.2.25

- kupa 基线：每日积分自动领取（headless 浏览器 + 阿里云验证码）、Cliproxy 出口、积分看板、首登奖励。

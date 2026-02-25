# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目概述

NewAPI 签到助手 - Chrome 扩展 (Manifest V3)，用于管理多个 NewAPI/OneAPI 站点的自动签到、余额查询等功能。

## 项目架构

```
├── manifest.json           # Chrome 扩展配置 (MV3)
├── background/
│   └── service-worker.js   # Service Worker 入口，消息路由中心
├── popup/
│   ├── popup.html/js/css   # 弹窗 UI，站点管理界面
├── content/
│   └── content.js          # 内容脚本，自动检测 NewAPI 站点并提取用户凭证
└── modules/
    ├── api.js              # API 请求封装（签到、用户信息、状态查询）
    ├── checkin.js          # 签到业务逻辑（单站、批量、自动签到）
    ├── storage.js          # chrome.storage.local 数据持久化（带内存缓存）
    └── utils.js            # 工具函数（日期格式化、URL 处理、安全、日志）
```

## 核心数据流

1. **消息通信**：Popup/Content ↔ Service Worker 通过 `chrome.runtime.sendMessage` 通信（带 10 秒超时）
2. **凭证获取**：
   - Token 模式：用户手动输入 API Token（推荐）
   - Session 模式：Content Script 自动从 localStorage 提取用户 ID，结合 Cookie 签到
3. **签到策略**：优先通过 `chrome.scripting.executeScript` 注入页面执行（利用 Cookie），失败后回退到直接 fetch

## 关键 API 端点

所有请求指向站点的 `/api/user/` 路径：
- `POST /api/user/checkin` - 签到
- `GET /api/user/self` - 获取用户信息和余额
- `GET /api/user/checkin` - 查询签到状态

## MV3 特有问题

1. **Service Worker 挂起**：MV3 的 Service Worker 会被自动挂起，内存中的 Map/Object 会丢失
   - 解决方案：使用 `chrome.storage.session` 替代内存缓存
   - 参考：`background/service-worker.js` 中的 `CredentialsCache`

2. **扩展上下文失效**：扩展重载时 Content Script 的 `chrome.runtime` 会失效
   - 解决方案：调用前检查 `chrome.runtime?.id` 是否存在
   - 参考：`content/content.js` 中的 `isExtensionContextValid()`

## 并发控制

批量操作（签到、刷新余额、漏签检查）使用并发控制，限制同时请求数为 3：
- `modules/checkin.js` 中的 `runWithConcurrency(items, fn, limit)` 工具函数
- 常量 `CONCURRENT_LIMIT = 3`

## 公共工具函数

`modules/utils.js` 和 `popup/popup.js` 提供以下关键工具：

| 函数 | 用途 |
|------|------|
| `Utils.hasValidCredentials(site)` | 检查站点凭证是否有效 |
| `Utils.escapeHtml(str)` | HTML 转义防止 XSS |
| `Utils.log(level, message, ...args)` | 统一日志输出 |
| `Utils.safeAsync(fn, fallback, context)` | 安全执行异步函数 |

## 性能优化

- **Storage 缓存**：`storage.js` 使用 5 秒 TTL 内存缓存，减少重复读取
- **消息超时**：`popup.js` 的 `sendMessage()` 带 10 秒超时，防止 UI 卡死

## 开发注意事项

- 使用 ES Modules（`type: "module"`），background 和 modules 间通过 import 引用
- 余额单位转换：`quota / 500000` 显示为美元
- 定时签到使用 `chrome.alarms` API，周期 24 小时
- 凭证缓存使用 `chrome.storage.session`（会话级，随浏览器关闭清除）
- 站点数据持久化使用 `chrome.storage.local`
- 用户输入必须通过 `Utils.escapeHtml()` 转义后再渲染

## 调试方法

1. 打开 `chrome://extensions/`，启用开发者模式
2. 点击「加载已解压的扩展程序」选择项目目录
3. Service Worker 日志：扩展卡片点击「Service Worker」链接
4. Popup 调试：右键扩展图标 → 审查弹出内容
5. Content Script 日志：在目标页面 DevTools Console 查看
6. 修改代码后需点击扩展卡片的刷新按钮重新加载

# evo-tls-proxy

[English README](./README.md)

面向 Windows 的 Claude Code 透明 TLS 代理。

它让 Claude Code 在客户端侧继续访问 `api.anthropic.com`，同时把真实流量透明转发到你自己的 Anthropic 兼容后端，例如本地 EvoRouter，或者外部网关如 MiniMax。

这个项目存在的原因是：Claude Code 对 `api.anthropic.com` 存在 first-party host 检查。如果你直接把 `ANTHROPIC_BASE_URL` 指向第三方网关，一些客户端侧能力可能会被静默降级。这个代理通过保留 `api.anthropic.com` 路径，把客户端行为尽量恢复到更接近官方直连的状态。

这个项目的思路也参考了这篇贴文中讨论的方向：
[使用第三方代理 Claude Code 的注意了，你的 tool_use 被优化没了](https://mp.weixin.qq.com/s/YCjpC2rknXo-wtnj9luxnQ)

## 工作原理

```text
Claude Code
  -> https://api.anthropic.com
  -> hosts 劫持到 127.0.0.1
  -> evo-tls-proxy 在本地终结 TLS
  -> 转发到真实后端
     - 本地 EvoRouter: http://127.0.0.1:4010
     - 外部兼容网关: https://api.minimaxi.com/anthropic
```

## 已验证内容

- Claude Code `v2.1.79` 已验证可通过透明代理工作
- 主聊天请求会转发为 `POST /v1/messages?beta=true`
- 当前 Claude Code 版本主鉴权头表现为 `Authorization: Bearer ...`
- 后台 `POST /api/event_logging/batch` 已由代理本地返回 `204`
- 与直接使用 `ANTHROPIC_BASE_URL=http://localhost:4010` 相比，透明代理模式下的 ToolSearch 行为更接近 first-party `api.anthropic.com`

## 环境要求

- Windows
- 已安装 Node.js
- 有管理员权限可修改 hosts 文件
- 已安装 Claude Code
- 有一个支持 Anthropic 兼容接口的后端

## 项目文件

```text
evo-tls-proxy/
├── enable.bat / enable.ps1
├── disable.bat / disable.ps1
├── start-proxy-visible.bat
├── generate-cert.js
├── tls-proxy.js
├── tls-proxy.config.json
├── test-proxy.js
└── certs/
```

## 配置方式

编辑 `tls-proxy.config.json`。

默认本地 EvoRouter 配置：

```json
{
  "listenPort": 443,
  "targetUrl": "",
  "targetHost": "127.0.0.1",
  "targetPort": 4010,
  "certsDir": "./certs"
}
```

外部 Anthropic 兼容网关示例：

```json
{
  "listenPort": 443,
  "targetUrl": "https://api.minimaxi.com/anthropic",
  "targetHost": "127.0.0.1",
  "targetPort": 4010,
  "certsDir": "./certs"
}
```

规则说明：

- `targetUrl` 为空时，代理使用 `targetHost` + `targetPort`
- `targetUrl` 不为空时，优先使用 `targetUrl`
- 如果 `targetUrl` 带基础路径，例如 `/anthropic`，代理会正确拼接后续 Claude 路径

## Claude Code 推荐配置

推荐环境变量示例：

```json
{
  "env": {
    "ANTHROPIC_BASE_URL": "https://api.anthropic.com",
    "ANTHROPIC_AUTH_TOKEN": "sk-ant-...",
    "NO_PROXY": "127.0.0.1,localhost,api.anthropic.com,.anthropic.com"
  }
}
```

注意：

- 使用 `https://api.anthropic.com`，不要写成 `https://api.anthropic.com/v1`
- 如果系统里设置了 `HTTP_PROXY` 或 `HTTPS_PROXY`，`NO_PROXY` 必须包含 `api.anthropic.com`
- 如果没有这条 `NO_PROXY`，流量可能直接绕过本地 hosts 映射，导致代理完全收不到请求

## 快速开始

1. 按你的后端修改 `tls-proxy.config.json`
2. 运行 `enable.bat`
   这一步会在需要时生成证书、修改 hosts、设置 `NODE_EXTRA_CA_CERTS`，然后自动尝试启动 `start-proxy-visible.bat`
3. 如果代理窗口没有自动出现，就手动运行 `start-proxy-visible.bat`
   在当前测试环境下，直接运行这个 `.bat` 的 Windows Terminal 表现最好
4. 确保真实后端已启动
   如果是本地模式，EvoRouter 应监听在 `127.0.0.1:4010`
5. 完全重启 Claude Code
6. 发送测试消息，并观察代理窗口日志

## 启动方式

- `enable.bat`
  负责系统配置，并在完成后尝试启动可见代理窗口
- `enable.ps1`
  执行提权后的配置步骤，并保留配置窗口方便查看
- `start-proxy-visible.bat`
  直接启动可见代理窗口；如果你只想单独启动或重启代理，也可以手动运行它
- `disable.bat`
  删除 hosts 条目、恢复 `NODE_EXTRA_CA_CERTS` 并停止代理进程

这样拆分是刻意设计的。当前测试环境下，可见代理窗口在最终由 `start-proxy-visible.bat` 拉起时，Windows Terminal 表现最好。

## 冒烟测试

不通过 Claude Code 也可以测试 TLS 链路：

```powershell
node .\test-proxy.js
```

如果代理和后端都正常，应该能看到 `200` 响应。

## 预期日志

典型成功日志：

```text
[TLS] Handshake success from 127.0.0.1:9871 SNI=api.anthropic.com
[#1] -> POST /v1/messages?beta=true [Claude Code]
[#1] -> Upstream POST http://127.0.0.1:4010/v1/messages?beta=true
[#1] <- 200
```

后台事件日志请求会被本地处理：

```text
[#2] -> POST /api/event_logging/batch [Claude Code]
[#2] <- Local 204 for /api/event_logging/batch
```

## ToolSearch 验证

我们做过一组 A/B 对照：

- 直接第三方路径：`ANTHROPIC_BASE_URL=http://localhost:4010`
- 透明代理路径：`ANTHROPIC_BASE_URL=https://api.anthropic.com` + hosts 劫持

观察结果：

- 直连 localhost 也能正常聊天
- 透明代理模式在代码库探索阶段更接近 first-party 路径的行为
- Claude 更倾向于进入完整搜索/探索工作流，而不是只做浅层关键词试探

Claude 日志中的佐证：

- 直连第三方路径时可能出现：
  `ToolSearch:optimistic disabled: ... is not a first-party Anthropic host`
- first-party 路径时可能出现：
  `ToolSearch:optimistic ... result=true`

这不是严格意义上的基准测试，但它正是这个项目存在的实际价值所在。

## 为什么这个项目仍然有意义

Claude Code 现在还有一个官方修复，大意是：

> Fixed API 400 errors when using `ANTHROPIC_BASE_URL` with a third-party gateway - tool search now correctly detects proxy endpoints and disables `tool_reference` blocks

这个修复当然有价值，但它并不等于透明代理方案已经没有必要。

它实际说明的是：

- Claude Code 现在能更正确地识别第三方网关
- 在检测到 third-party gateway 时，它会主动关闭一部分不兼容的 `tool_reference` 相关内容
- 这样可以减少过去那类 `400` 错误

但这依然属于“第三方分支下的兼容性降级处理”。

而本项目想解决的是另一件事：

- 尽量让 Claude Code 保持在 first-party `api.anthropic.com` 的客户端路径上
- 尽量避免一开始就进入 third-party gateway 检测分支
- 目标不是“让降级后的第三方模式少报错”，而是“尽量保留更接近官方路径的客户端行为”

所以，这个官方修复提升的是 third-party 兼容性；而 `evo-tls-proxy` 仍然在解决另外一个目标：尽量保留 first-party 行为。

## 已知限制

- `POST /v1/messages/count_tokens?beta=true` 目前并不是所有后端都完整兼容
- 某些后端下它可能会超时，但主 `POST /v1/messages` 仍然能成功
- Windows 控制台行为会受启动方式影响
- 当前主要验证目标是 Claude Code `v2.1.79`，未来版本可能改变请求行为

## 安全说明

- 本项目会安装一个本地 CA 证书，用于拦截 `api.anthropic.com`
- 启用期间，任何通过 hosts 命中 `api.anthropic.com` 的本机进程都会被重定向到本代理
- 请妥善保管 `certs/` 目录
- 不要提交 `hosts.bak` 或任何私钥/证书产物

## 发布前检查

在发布或分享前，建议确认：

1. `tls-proxy.config.json` 已恢复为通用默认配置，而不是你的个人上游地址
2. `certs/` 不进入 git
3. `hosts.bak` 不进入 git
4. README 中已清楚写明 Claude Code 推荐配置
5. 你实际测试过本地后端模式和你准备宣称支持的外部网关模式

## License

当前为 `ISC`，见 [LICENSE](./LICENSE)。

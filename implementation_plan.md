# 透明代理：绕过 Claude Code `JB()` 域名检查

Claude Code 客户端内置域名检查函数 `JB()`，当 `ANTHROPIC_BASE_URL` 指向非 `api.anthropic.com` 地址时，静默禁用 ToolSearch 等功能。本方案通过 DNS 劫持 + 本地 TLS 终结，让 Claude Code 认为自己在和官方通信，同时实际流量转发到 EvoRouter。

## User Review Required

> [!IMPORTANT]
> 此方案需要 **管理员权限** 修改 [C:\Windows\System32\drivers\etc\hosts](file:///Windows/System32/drivers/etc/hosts) 文件。启用/禁用脚本会自动请求提权。

> [!WARNING]
> 启用期间，本机所有访问 `api.anthropic.com` 的程序（浏览器、其他客户端）都会被劫持到本地。如需保留直连官方的能力，需在 `disable` 后操作。

## Proposed Changes

### TLS Proxy Module

所有新文件集中在 `scripts/tls-proxy/` 目录下，与主路由代码完全解耦。

---

#### [NEW] [generate-cert.js](file:///c:/Data/Codex/EvoRouter/scripts/tls-proxy/generate-cert.js)

使用 Node.js 子进程调用 `openssl` 生成：
- 自签 Root CA（`ca.key` + `ca.crt`），10 年有效期
- 为 `api.anthropic.com` 签发的服务器证书（`server.key` + `server.crt`），1 年有效期，含 SAN
- 所有证书文件输出到 `scripts/tls-proxy/certs/` 目录
- 幂等：如果 `certs/` 已存在则跳过，加 `--force` 参数可重新生成

---

#### [NEW] [tls-proxy.js](file:///c:/Data/Codex/EvoRouter/scripts/tls-proxy/tls-proxy.js)

纯 Node.js TLS 反向代理（无外部依赖）：
- 使用 `https.createServer` 监听 `443`，加载 `certs/server.key` + `certs/server.crt`
- 所有请求通过 `http.request` 转发到 `http://127.0.0.1:4010`（EvoRouter）
- 透传完整 headers、body、streaming
- 配置项通过 `tls-proxy.config.json` 读取：
  ```json
  {
    "listenPort": 443,
    "targetHost": "127.0.0.1",
    "targetPort": 4010,
    "certsDir": "./certs"
  }
  ```

---

#### [NEW] [tls-proxy.config.json](file:///c:/Data/Codex/EvoRouter/scripts/tls-proxy/tls-proxy.config.json)

默认配置文件，所有参数可自定义修改。

---

#### [NEW] [enable.ps1](file:///c:/Data/Codex/EvoRouter/scripts/tls-proxy/enable.ps1)

一键启用脚本（需管理员权限）：
1. 检查 `certs/` 是否存在，没有则自动调用 `generate-cert.js`
2. 备份当前 hosts 文件为 `hosts.bak`
3. 在 hosts 末尾追加 `127.0.0.1 api.anthropic.com`（带 `# EvoRouter-TLS-Proxy` 标记）
4. 设置用户级环境变量 `NODE_EXTRA_CA_CERTS` 指向 `ca.crt`
5. 启动 `tls-proxy.js` 后台进程
6. 提示用户取消 `ANTHROPIC_BASE_URL` 设置（如果存在）

---

#### [NEW] [disable.ps1](file:///c:/Data/Codex/EvoRouter/scripts/tls-proxy/disable.ps1)

一键撤回脚本（需管理员权限）：
1. 从 hosts 文件中移除带 `# EvoRouter-TLS-Proxy` 标记的行
2. 移除用户级环境变量 `NODE_EXTRA_CA_CERTS`
3. 停止 `tls-proxy.js` 进程
4. 提示用户恢复 `ANTHROPIC_BASE_URL`（如果之前有的话）

---

#### [NEW] [enable.bat](file:///c:/Data/Codex/EvoRouter/scripts/tls-proxy/enable.bat) / [disable.bat](file:///c:/Data/Codex/EvoRouter/scripts/tls-proxy/disable.bat)

双击快捷入口，内部自动提权调用对应 [.ps1](file:///c:/Data/Codex/EvoRouter/scripts/stop-evorouter.ps1) 脚本。

---

### .gitignore Update

#### [MODIFY] [.gitignore](file:///c:/Data/Codex/EvoRouter/.gitignore)

添加 `scripts/tls-proxy/certs/` 排除规则，私钥不入库。

## Verification Plan

### Automated Tests

1. **证书生成验证**：运行 `node scripts/tls-proxy/generate-cert.js`，检查 `certs/` 下是否生成 4 个文件（`ca.key`, `ca.crt`, `server.key`, `server.crt`）
2. **语法检查**：`node --check scripts/tls-proxy/tls-proxy.js`
3. **TLS 握手验证**：启动 tls-proxy 后，使用 `curl --cacert certs/ca.crt https://api.anthropic.com:443/health` 验证 TLS 终结 + 转发到 EvoRouter 的 `/health` 端点返回 `{"status":"ok"}`

### Manual Verification

1. 运行 `enable.bat` → 确认 hosts 文件新增 `127.0.0.1 api.anthropic.com` 行
2. 确认 EvoRouter 在 4010 端口运行
3. 使用 Claude Code（不设 `ANTHROPIC_BASE_URL`）发送一条消息，观察 EvoRouter 日志是否收到请求
4. 运行 `disable.bat` → 确认 hosts 恢复、TLS 代理停止
5. 验证 `api.anthropic.com` 重新解析到 Anthropic 官方 IP

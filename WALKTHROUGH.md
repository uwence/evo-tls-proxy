# evo-tls-proxy Walkthrough

> 创建时间：2026-03-19 | 项目版本：v1.0.0

---

## 背景：为什么需要这个工具

Claude Code 客户端二进制内部存在一个域名校验函数 `JB()`：

```javascript
function JB() {
  let H = process.env.ANTHROPIC_BASE_URL;
  if (!H) return true;
  try {
    let $ = new URL(H).host;
    return ["api.anthropic.com"].includes($);
  } catch { return false; }
}
```

**逻辑**：
- 未设置 `ANTHROPIC_BASE_URL` → 返回 `true`（全功能）
- Host 是 `api.anthropic.com` → 返回 `true`（全功能）
- 任何其他地址（包括 EvoRouter 等第三方代理）→ 返回 `false`

**影响**：`JB()` 返回 `false` 时，以下功能被**静默禁用**（无任何报错提示）：

| 被禁用的功能 | 影响 |
|---|---|
| ToolSearch 优化模式 | 工具调用决策能力下降，"感觉模型变笨了" |
| OAuth 登录 / API Key 校验 | 无法使用 Anthropic 账号体系 |
| Team Memory 同步 | 无 |
| Settings 云同步 | 无 |

**关键结论**：ToolSearch 是纯客户端侧逻辑，与后端地址无关，但被一刀切地和账号功能捆绑在一起。EvoRouter 后端协议透传完全没问题，问题出在客户端自己锁死了功能。

---

## 解决思路：透明网络劫持

不修改 Claude Code 二进制，也不设置 `ANTHROPIC_BASE_URL`，而是在**网络层**做透明劫持：

```
Claude Code（不设 ANTHROPIC_BASE_URL）
    ↓ 默认访问 api.anthropic.com:443
    ↓ hosts 文件将 api.anthropic.com 指向 127.0.0.1
evo-tls-proxy（本地 HTTPS 服务，持有自签证书）
    ↓ TLS 终结后，HTTP 转发
EvoRouter（本地 :4010）
    ↓ 智能路由到真实上游模型
```

Claude Code 始终认为自己在和 `api.anthropic.com` 通信，`JB()` 自然返回 `true`，所有功能正常开启。

---

## 项目文件结构

```
evo-tls-proxy/
├── generate-cert.js        # 纯 Node.js 自签 CA + 服务器证书生成（无 openssl 依赖）
├── tls-proxy.js            # TLS 反向代理主程序
├── tls-proxy.config.json   # 配置文件（端口、目标地址等）
├── enable.ps1 / enable.bat # 一键启用（自动提权）
├── disable.ps1 / disable.bat # 一键撤回
├── README.md               # 快速说明
├── .gitignore              # 排除 certs/（私钥不入库）
└── certs/                  # 生成的证书（git ignored）
    ├── ca.key / ca.crt     # 自签 Root CA（10年有效期）
    ├── server.key          # api.anthropic.com 私钥
    └── server.crt          # api.anthropic.com 证书（CA签发，1年有效期，含SAN）
```

---

## 核心技术细节

### 证书生成（generate-cert.js）

**纯 Node.js 实现**，不依赖 `openssl`。使用 `crypto.generateKeyPairSync` + 手写 ASN.1/DER 编码实现完整的 X.509 证书构建流程：

1. 生成 Root CA（RSA 2048，10年有效期，BasicConstraints: isCA=true）
2. 用 CA 私钥签发 `api.anthropic.com` 的服务器证书（1年有效期，含 SAN 扩展）
3. 输出 4 个文件到 `certs/`

幂等执行：`certs/` 已存在时跳过，加 `--force` 强制重新生成。

### TLS 反向代理（tls-proxy.js）

- `https.createServer` 加载自签证书，监听 `127.0.0.1:443`
- 每个请求通过 `http.request` 转发到 EvoRouter（`http://127.0.0.1:4010`）
- `pipe()` 透传 body 和 streaming，完整保持流式响应
- 请求级日志：时间戳 + 请求序号 + UA 识别（`🤖 Claude Code` vs `🌐 Other`）+ 响应状态 + 延迟

### enable.ps1 执行的操作（全部可撤回）

| 操作 | 撤回方式 |
|---|---|
| 修改 hosts 文件（追加带 `# EvoRouter-TLS-Proxy` 标记的行） | disable.ps1 按标记精确移除 |
| 备份原 hosts 到 `hosts.bak` | 可手动还原 |
| 设置用户级环境变量 `NODE_EXTRA_CA_CERTS` 指向 `ca.crt` | disable.ps1 自动恢复旧值 |
| 启动 `tls-proxy.js` 进程 | disable.ps1 按进程命令行匹配精确 kill |
| 刷新 DNS 缓存（`ipconfig /flushdns`） | 自动 |

---

## 使用流程

### 第一次启用

```
1. 确保 EvoRouter 在 127.0.0.1:4010 运行
2. 双击 enable.bat（Windows 会弹出 UAC 提权确认）
3. 取消 ANTHROPIC_BASE_URL 环境变量（如果之前设置了的话）
4. 重启 Claude Code 或打开新终端
```

### 验证是否生效

**方法 1 - 看 TLS 代理窗口**：使用 Claude Code 发送任意消息，代理窗口应出现：
```
[2026-03-19T10:45:12+08:00] [#1] ➡️  POST /v1/messages [🤖 Claude Code]
[2026-03-19T10:45:15+08:00] [#1] ⬅️  200 (3012ms)
```

**方法 2 - Node.js 冒烟测试**（和 Claude Code 走同样 TLS 路径）：
```powershell
node -e "process.env.NODE_EXTRA_CA_CERTS='C:\\Data\\ProjectAgent\\evo-tls-proxy\\certs\\ca.crt'; const https=require('https'); https.get('https://api.anthropic.com/health', r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>console.log(r.statusCode,d))}).on('error',e=>console.error(e.message))"
```
期望响应：`200 {"status":"ok","router":"active","version":"1.0.0-standalone"}`

> ⚠️ Windows PowerShell 中 `curl` 是 `Invoke-WebRequest` 的别名，不支持 `--cacert`。请使用 `curl.exe`（加 .exe 后缀）或上面的 Node.js 方案。

**方法 3 - 检查 Claude Code verbose 日志**：若 ToolSearch 已恢复，不会出现：
```
[ToolSearch:optimistic] disabled: ANTHROPIC_BASE_URL=... is not a first-party Anthropic host
```

**方法 4 - 看 EvoRouter 日志**：EvoRouter 控制台应打印：
```
[EvoRouter] 🔮 Anthropic /v1/messages incoming — model: "...", stream: true
```

### 禁用

```
双击 disable.bat（自动提权）→ 所有改动精确撤回
```

---

## 常见问题排查

| 症状 | 可能原因 | 解决 |
|---|---|---|
| TLS 代理窗口无请求日志 | DNS 缓存未刷新 / hosts 未生效 | 重启终端后再试；手动 `ipconfig /flushdns` |
| `502 Bad Gateway` | EvoRouter 未运行 | 先启动 EvoRouter（端口 4010） |
| `ERR_CERT_AUTHORITY_INVALID` | `NODE_EXTRA_CA_CERTS` 未生效 | 重启相关终端/进程，让新环境变量生效 |
| 端口 443 被占用 | IIS 或其他服务 | 检查占用进程：`netstat -ano \| findstr :443` |
| 代理启动后立即退出 | 权限不足 | 确认以管理员权限运行 |

# evo-tls-proxy

透明 TLS 代理，绕过 Claude Code 客户端 `JB()` 域名检查，恢复 ToolSearch 等被静默禁用的功能。

## 原理

```
Claude Code → api.anthropic.com:443 (JB() = true, ToolSearch ON)
         ↓ hosts 劫持到 127.0.0.1
  evo-tls-proxy (TLS 终结, 自签证书)
         ↓ HTTP 转发
  EvoRouter :4010
```

## 快速使用

**启用**：双击 `enable.bat`（自动请求管理员权限）
- 自动生成自签 CA + 服务器证书
- 修改 hosts 文件（带 `# EvoRouter-TLS-Proxy` 标记）
- 设置 `NODE_EXTRA_CA_CERTS` 环境变量
- 启动 TLS 反向代理

**禁用**：双击 `disable.bat`
- 精确移除 hosts 中带标记的行
- 恢复 `NODE_EXTRA_CA_CERTS` 环境变量
- 停止代理进程

## 前提条件

1. Node.js 已安装
2. EvoRouter 在 `127.0.0.1:4010` 运行
3. 取消 `ANTHROPIC_BASE_URL` 环境变量设置

## 配置

编辑 `tls-proxy.config.json`：

```json
{
  "listenPort": 443,
  "targetHost": "127.0.0.1",
  "targetPort": 4010,
  "certsDir": "./certs"
}
```

## 文件结构

```
evo-tls-proxy/
├── enable.bat / enable.ps1    # 一键启用
├── disable.bat / disable.ps1  # 一键撤回
├── generate-cert.js           # 证书生成（纯 Node.js, 无 openssl 依赖）
├── tls-proxy.js               # TLS 反向代理
├── tls-proxy.config.json      # 配置文件
└── certs/                     # 生成的证书（git ignored）
```

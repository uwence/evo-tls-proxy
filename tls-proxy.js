/**
 * tls-proxy.js
 * 
 * Transparent TLS reverse proxy: terminates TLS for api.anthropic.com
 * and forwards all traffic to EvoRouter (HTTP).
 * 
 * Config: tls-proxy.config.json
 * Usage: node tls-proxy.js
 */

const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');

// ── Load config ──
const CONFIG_PATH = path.join(__dirname, 'tls-proxy.config.json');
let config;
try {
    config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
} catch (err) {
    console.error(`[evo-tls-proxy] Failed to read config: ${err.message}`);
    process.exit(1);
}

const LISTEN_PORT = config.listenPort || 443;
const CERTS_DIR = path.resolve(__dirname, config.certsDir || './certs');

// targetUrl takes precedence over legacy targetHost/targetPort
// Empty/null → use legacy fields; a full URL → use https.request or http.request
const TARGET_URL = config.targetUrl || null;
const TARGET_HOST = config.targetHost || '127.0.0.1';
const TARGET_PORT = config.targetPort || 4010;

// ── Load certs ──
const keyPath = path.join(CERTS_DIR, 'server.key');
const certPath = path.join(CERTS_DIR, 'server.crt');

if (!fs.existsSync(keyPath) || !fs.existsSync(certPath)) {
    console.error(`[evo-tls-proxy] Certificates not found in ${CERTS_DIR}/`);
    console.error(`[evo-tls-proxy] Run "node generate-cert.js" first.`);
    process.exit(1);
}

const tlsOptions = {
    key: fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath),
};

// ── Logging helpers ──
let requestCount = 0;
function stamp() {
    const d = new Date();
    return new Date(d.getTime() + 8 * 3600 * 1000).toISOString().replace('Z', '+08:00');
}

function redactHeaderValue(name, value) {
    if (value == null) return value;
    const lowerName = name.toLowerCase();
    if (lowerName === 'authorization' || lowerName === 'x-api-key' || lowerName === 'proxy-authorization') {
        const str = String(value);
        return str.length <= 12 ? '[redacted]' : `${str.slice(0, 6)}...[redacted]...${str.slice(-4)}`;
    }
    return value;
}

function pickDebugHeaders(headers) {
    const headerNames = [
        'host',
        'content-type',
        'content-length',
        'user-agent',
        'anthropic-version',
        'x-api-key',
        'authorization',
        'x-forwarded-for',
        'x-forwarded-host',
        'x-forwarded-proto',
        'x-original-host',
        'x-original-url',
    ];
    const summary = {};
    for (const name of headerNames) {
        if (headers[name] !== undefined) {
            summary[name] = redactHeaderValue(name, headers[name]);
        }
    }
    return summary;
}

// ── Create HTTPS server ──
const server = https.createServer(tlsOptions, (clientReq, clientRes) => {
    const reqId = ++requestCount;
    const startTime = Date.now();
    const ua = clientReq.headers['user-agent'] || '(none)';
    const isClaudeCode = ua.includes('claude') || ua.includes('Claude') || !!clientReq.headers['anthropic-version'];
    const clientTag = isClaudeCode ? '🤖 Claude Code' : '🌐 Other';

    console.log(`[${stamp()}] [#${reqId}] ➡️  ${clientReq.method} ${clientReq.url} [${clientTag}]`);

    if (clientReq.method === 'POST' && clientReq.url === '/api/event_logging/batch') {
        clientReq.resume();
        const latency = Date.now() - startTime;
        console.log(`[${stamp()}] [#${reqId}] ↩️  Local 204 for /api/event_logging/batch (${latency}ms)`);
        clientRes.writeHead(204);
        clientRes.end();
        return;
    }

    let proxyReq;
    if (TARGET_URL) {
        const urlObj = new URL(TARGET_URL);
        const isHttps = urlObj.protocol === 'https:';
        const httpMod = isHttps ? https : http;
        const upstreamPath = urlObj.pathname === '/'
            ? clientReq.url
            : urlObj.pathname.replace(/\/$/, '') + clientReq.url;
        const upstreamHeaders = {
            ...clientReq.headers,
            host: urlObj.host,
            'x-forwarded-for': clientReq.socket.remoteAddress || '',
            'x-forwarded-host': clientReq.headers.host || '',
            'x-forwarded-proto': 'https',
            'x-original-host': clientReq.headers.host || '',
            'x-original-url': clientReq.url,
        };
        const proxyOptions = {
            hostname: urlObj.hostname,
            port: urlObj.port || (isHttps ? 443 : 80),
            path: upstreamPath,
            method: clientReq.method,
            headers: upstreamHeaders,
            ...(isHttps ? { rejectUnauthorized: false } : {}),
        };

        console.log(
            `[${stamp()}] [#${reqId}] ⇢ Upstream ${clientReq.method} ${isHttps ? 'https' : 'http'}://${urlObj.host}${upstreamPath} ${JSON.stringify(pickDebugHeaders(upstreamHeaders))}`
        );

        proxyReq = httpMod.request(proxyOptions, (proxyRes) => {
            const latency = Date.now() - startTime;
            console.log(`[${stamp()}] [#${reqId}] ⬅️  ${proxyRes.statusCode} (${latency}ms)`);
            clientRes.writeHead(proxyRes.statusCode, proxyRes.headers);
            proxyRes.pipe(clientRes, { end: true });
        });

        proxyReq.on('timeout', () => {
            const latency = Date.now() - startTime;
            console.error(`[${stamp()}] [#${reqId}] ⏰ Upstream timeout (${latency}ms)`);
            proxyReq.destroy();
        });

        proxyReq.setTimeout(15000);
    } else {
        const upstreamHeaders = {
            ...clientReq.headers,
            host: `${TARGET_HOST}:${TARGET_PORT}`,
            'x-forwarded-for': clientReq.socket.remoteAddress || '',
            'x-forwarded-host': clientReq.headers.host || '',
            'x-forwarded-proto': 'https',
            'x-original-host': clientReq.headers.host || '',
            'x-original-url': clientReq.url,
        };
        const proxyOptions = {
            hostname: TARGET_HOST,
            port: TARGET_PORT,
            path: clientReq.url,
            method: clientReq.method,
            headers: upstreamHeaders,
        };

        console.log(
            `[${stamp()}] [#${reqId}] ⇢ Upstream ${clientReq.method} http://${TARGET_HOST}:${TARGET_PORT}${clientReq.url} ${JSON.stringify(pickDebugHeaders(upstreamHeaders))}`
        );

        proxyReq = http.request(proxyOptions, (proxyRes) => {
            const latency = Date.now() - startTime;
            console.log(`[${stamp()}] [#${reqId}] ⬅️  ${proxyRes.statusCode} (${latency}ms)`);
            clientRes.writeHead(proxyRes.statusCode, proxyRes.headers);
            proxyRes.pipe(clientRes, { end: true });
        });

        proxyReq.on('timeout', () => {
            const latency = Date.now() - startTime;
            console.error(`[${stamp()}] [#${reqId}] ⏰ Upstream timeout (${latency}ms)`);
            proxyReq.destroy();
        });

        proxyReq.setTimeout(15000);
    }

    proxyReq.on('error', (err) => {
        const latency = Date.now() - startTime;
        console.error(`[${stamp()}] [#${reqId}] ❌ Upstream error: ${err.message} (${latency}ms)`);
        if (!clientRes.headersSent) {
            clientRes.writeHead(502, { 'Content-Type': 'application/json' });
        }
        if (!clientRes.writableEnded) {
            clientRes.end(JSON.stringify({ error: { message: `TLS proxy upstream error: ${err.message}` } }));
        }
    });

    clientReq.pipe(proxyReq, { end: true });

    clientReq.on('error', (err) => {
        console.error(`[${stamp()}] [#${reqId}] Client request error: ${err.message}`);
        proxyReq.destroy();
    });
});

server.on('secureConnection', (tlsSocket) => {
    const remote = `${tlsSocket.remoteAddress || 'unknown'}:${tlsSocket.remotePort || 'unknown'}`;
    const servername = tlsSocket.servername || '(none)';
    console.log(`[${stamp()}] [TLS] Handshake success from ${remote} SNI=${servername}`);
});

server.on('tlsClientError', (err, tlsSocket) => {
    const remote = tlsSocket ? `${tlsSocket.remoteAddress || 'unknown'}:${tlsSocket.remotePort || 'unknown'}` : 'unknown';
    console.error(`[${stamp()}] [TLS] Handshake failed from ${remote}: ${err.message}`);
});

server.on('error', (err) => {
    if (err.code === 'EACCES') {
        console.error(`[evo-tls-proxy] ❌ Permission denied on port ${LISTEN_PORT}. Run as Administrator.`);
    } else if (err.code === 'EADDRINUSE') {
        console.error(`[evo-tls-proxy] ❌ Port ${LISTEN_PORT} is already in use.`);
    } else {
        console.error(`[evo-tls-proxy] ❌ Server error: ${err.message}`);
    }
    process.exit(1);
});

server.listen(LISTEN_PORT, '127.0.0.1', () => {
    const targetDesc = TARGET_URL ? `${TARGET_URL}` : `http://${TARGET_HOST}:${TARGET_PORT}`;
    console.log(`[evo-tls-proxy] ✅ TLS proxy listening on https://127.0.0.1:${LISTEN_PORT}`);
    console.log(`[evo-tls-proxy] ➡️  Forwarding to ${targetDesc}`);
    console.log(`[evo-tls-proxy] Press Ctrl+C to stop.`);
});

// Graceful shutdown
process.on('SIGINT', () => {
    console.log('\n[evo-tls-proxy] Shutting down...');
    server.close(() => process.exit(0));
});
process.on('SIGTERM', () => {
    server.close(() => process.exit(0));
});

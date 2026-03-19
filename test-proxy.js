const https = require('https');
const fs = require('fs');
const path = require('path');

const CA_CERT = fs.readFileSync(path.join(__dirname, 'certs', 'ca.crt'));
const API_KEY = process.env.TEST_API_KEY || '';

const headers = {
  'Host': 'api.anthropic.com',
  'anthropic-version': '2023-06-01',
  'content-type': 'application/json',
  'user-agent': 'Claude Code (Test Script)'
};

if (API_KEY) {
  headers['x-api-key'] = API_KEY;
}

const options = {
  hostname: '127.0.0.1',
  port: 443,
  servername: 'api.anthropic.com',
  path: '/v1/messages',
  method: 'POST',
  ca: CA_CERT,
  headers
};

const req = https.request(options, (res) => {
  console.log(`\n[Test Script] Status Code: ${res.statusCode}`);
  console.log(`[Test Script] Headers:`, res.headers);
  
  let data = '';
  res.on('data', (chunk) => {
    data += chunk;
  });
  
  res.on('end', () => {
    console.log(`\n[Test Script] Response Body:\n${data.substring(0, 500)}${data.length > 500 ? '...' : ''}\n`);
  });
});

req.on('error', (error) => {
  console.error(`[Test Script] Request Error:`, error.message);
});

// Send a dummy payload
const payload = JSON.stringify({
  model: "claude-3-haiku-20240307",
  max_tokens: 10,
  messages: [{ role: "user", content: "Test message from standalone script." }]
});

req.write(payload);
req.end();

console.log("[Test Script] Sending request to proxy (127.0.0.1:443) masquerading as api.anthropic.com...");
if (!API_KEY) {
  console.log("[Test Script] TEST_API_KEY not set; sending request without x-api-key for local EvoRouter debugging.");
}

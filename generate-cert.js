/**
 * generate-cert.js
 * 
 * Generate a self-signed Root CA and a server certificate for api.anthropic.com
 * using pure Node.js crypto (no openssl dependency).
 * 
 * Output: certs/ca.key, certs/ca.crt, certs/server.key, certs/server.crt
 * 
 * Usage:
 *   node generate-cert.js          # skip if certs/ already exists
 *   node generate-cert.js --force  # regenerate even if certs/ exists
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const CERTS_DIR = path.join(__dirname, 'certs');
const FORCE = process.argv.includes('--force');

// ── ASN.1 / DER helpers ─────────────────────────────────────────────

function encodeLength(len) {
    if (len < 0x80) return Buffer.from([len]);
    if (len < 0x100) return Buffer.from([0x81, len]);
    return Buffer.from([0x82, (len >> 8) & 0xff, len & 0xff]);
}

function derSequence(parts) {
    const body = Buffer.concat(parts);
    return Buffer.concat([Buffer.from([0x30]), encodeLength(body.length), body]);
}

function derSet(parts) {
    const body = Buffer.concat(parts);
    return Buffer.concat([Buffer.from([0x31]), encodeLength(body.length), body]);
}

function derOID(oidStr) {
    const parts = oidStr.split('.').map(Number);
    const bytes = [40 * parts[0] + parts[1]];
    for (let i = 2; i < parts.length; i++) {
        let v = parts[i];
        if (v < 128) {
            bytes.push(v);
        } else {
            const enc = [];
            enc.push(v & 0x7f);
            v >>= 7;
            while (v > 0) {
                enc.push(0x80 | (v & 0x7f));
                v >>= 7;
            }
            enc.reverse();
            bytes.push(...enc);
        }
    }
    const buf = Buffer.from(bytes);
    return Buffer.concat([Buffer.from([0x06]), encodeLength(buf.length), buf]);
}

function derUTF8String(str) {
    const buf = Buffer.from(str, 'utf8');
    return Buffer.concat([Buffer.from([0x0c]), encodeLength(buf.length), buf]);
}

function derPrintableString(str) {
    const buf = Buffer.from(str, 'ascii');
    return Buffer.concat([Buffer.from([0x13]), encodeLength(buf.length), buf]);
}

function derIA5String(str) {
    const buf = Buffer.from(str, 'ascii');
    return Buffer.concat([Buffer.from([0x16]), encodeLength(buf.length), buf]);
}

function derInteger(val) {
    if (Buffer.isBuffer(val)) {
        // Ensure positive by prepending 0x00 if high bit set
        if (val[0] & 0x80) val = Buffer.concat([Buffer.from([0x00]), val]);
        return Buffer.concat([Buffer.from([0x02]), encodeLength(val.length), val]);
    }
    // Small number
    const bytes = [];
    let v = val;
    do {
        bytes.unshift(v & 0xff);
        v >>= 8;
    } while (v > 0);
    if (bytes[0] & 0x80) bytes.unshift(0);
    const buf = Buffer.from(bytes);
    return Buffer.concat([Buffer.from([0x02]), encodeLength(buf.length), buf]);
}

function derBitString(buf) {
    // Wrap with 0 unused bits prefix
    const content = Buffer.concat([Buffer.from([0x00]), buf]);
    return Buffer.concat([Buffer.from([0x03]), encodeLength(content.length), content]);
}

function derOctetString(buf) {
    return Buffer.concat([Buffer.from([0x04]), encodeLength(buf.length), buf]);
}

function derExplicit(tag, content) {
    return Buffer.concat([Buffer.from([0xa0 | tag]), encodeLength(content.length), content]);
}

function derBoolean(val) {
    return Buffer.from([0x01, 0x01, val ? 0xff : 0x00]);
}

function derGeneralizedTime(date) {
    const s = date.toISOString().replace(/[-:T]/g, '').replace(/\.\d+/, '');
    const buf = Buffer.from(s, 'ascii');
    return Buffer.concat([Buffer.from([0x18]), encodeLength(buf.length), buf]);
}

function derNull() {
    return Buffer.from([0x05, 0x00]);
}

// ── X.509 Certificate Building ──────────────────────────────────────

const OID_CN = '2.5.4.3';
const OID_O = '2.5.4.10';
const OID_SHA256_RSA = '1.2.840.113549.1.1.11';
const OID_RSA = '1.2.840.113549.1.1.1';
const OID_BASIC_CONSTRAINTS = '2.5.29.19';
const OID_KEY_USAGE = '2.5.29.15';
const OID_SAN = '2.5.29.17';

function buildRDN(oid, value) {
    return derSet([derSequence([derOID(oid), derUTF8String(value)])]);
}

function buildName(cn, org) {
    const parts = [buildRDN(OID_CN, cn)];
    if (org) parts.push(buildRDN(OID_O, org));
    return derSequence(parts);
}

function buildValidity(notBefore, notAfter) {
    return derSequence([derGeneralizedTime(notBefore), derGeneralizedTime(notAfter)]);
}

function extractPublicKeyDER(publicKey) {
    // Export as DER SubjectPublicKeyInfo
    return publicKey.export({ type: 'spki', format: 'der' });
}

function buildExtensions(exts) {
    return derExplicit(3, derSequence(exts));
}

function buildBasicConstraints(isCA) {
    const value = derSequence(isCA ? [derBoolean(true)] : []);
    return derSequence([derOID(OID_BASIC_CONSTRAINTS), derBoolean(true), derOctetString(value)]);
}

function buildKeyUsage(bits) {
    // bits: e.g. 0x06 for keyCertSign + cRLSign, 0x05 for digitalSignature + keyEncipherment
    const usage = Buffer.from([bits]);
    const bitStr = Buffer.concat([Buffer.from([0x03, 0x02, 0x01]), usage]);  // 1 unused bit
    return derSequence([derOID(OID_KEY_USAGE), derBoolean(true), derOctetString(bitStr)]);
}

function buildSAN(dnsNames) {
    const entries = dnsNames.map(name => {
        const buf = Buffer.from(name, 'ascii');
        return Buffer.concat([Buffer.from([0x82]), encodeLength(buf.length), buf]); // context tag 2 = dNSName
    });
    const sanValue = derSequence(entries);
    return derSequence([derOID(OID_SAN), derOctetString(sanValue)]);
}

function signTBS(tbsCertDER, privateKey) {
    const signer = crypto.createSign('SHA256');
    signer.update(tbsCertDER);
    return signer.sign(privateKey);
}

function buildCertificate(tbsCert, signatureValue) {
    const algId = derSequence([derOID(OID_SHA256_RSA), derNull()]);
    return derSequence([tbsCert, algId, derBitString(signatureValue)]);
}

function buildTBSCertificate({ serial, issuer, subject, notBefore, notAfter, publicKey, extensions }) {
    const parts = [
        derExplicit(0, derInteger(2)),             // version v3
        derInteger(serial),                        // serialNumber
        derSequence([derOID(OID_SHA256_RSA), derNull()]), // signature algorithm
        issuer,                                    // issuer
        buildValidity(notBefore, notAfter),        // validity
        subject,                                   // subject
        extractPublicKeyDER(publicKey),             // subjectPublicKeyInfo (raw DER)
    ];
    if (extensions) parts.push(buildExtensions(extensions));
    return derSequence(parts);
}

function toPEM(der, label) {
    const b64 = der.toString('base64');
    const lines = b64.match(/.{1,64}/g) || [];
    return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

// ── Main ─────────────────────────────────────────────────────────────

function main() {
    if (fs.existsSync(CERTS_DIR) && !FORCE) {
        console.log(`[evo-tls-proxy] certs/ already exists. Use --force to regenerate.`);
        console.log(`[evo-tls-proxy] Files: ${fs.readdirSync(CERTS_DIR).join(', ')}`);
        return;
    }

    fs.mkdirSync(CERTS_DIR, { recursive: true });

    const now = new Date();
    const tenYearsLater = new Date(now.getTime() + 10 * 365.25 * 24 * 3600 * 1000);
    const oneYearLater = new Date(now.getTime() + 365 * 24 * 3600 * 1000);

    // ── 1. Generate CA key pair ──
    console.log('[evo-tls-proxy] Generating Root CA key pair (RSA 2048)...');
    const { publicKey: caPub, privateKey: caPriv } = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
    });

    const caName = buildName('EvoRouter Local CA', 'EvoRouter');
    const caSerial = crypto.randomBytes(16);

    const caTBS = buildTBSCertificate({
        serial: caSerial,
        issuer: caName,
        subject: caName,
        notBefore: now,
        notAfter: tenYearsLater,
        publicKey: caPub,
        extensions: [
            buildBasicConstraints(true),
            buildKeyUsage(0x06), // keyCertSign + cRLSign
        ]
    });

    const caSig = signTBS(caTBS, caPriv);
    const caCertDER = buildCertificate(caTBS, caSig);

    fs.writeFileSync(path.join(CERTS_DIR, 'ca.key'), caPriv.export({ type: 'pkcs8', format: 'pem' }));
    fs.writeFileSync(path.join(CERTS_DIR, 'ca.crt'), toPEM(caCertDER, 'CERTIFICATE'));

    console.log('[evo-tls-proxy] ✅ Root CA generated: certs/ca.key, certs/ca.crt');

    // ── 2. Generate server key pair ──
    console.log('[evo-tls-proxy] Generating server certificate for api.anthropic.com...');
    const { publicKey: srvPub, privateKey: srvPriv } = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
    });

    const srvName = buildName('api.anthropic.com');
    const srvSerial = crypto.randomBytes(16);

    const srvTBS = buildTBSCertificate({
        serial: srvSerial,
        issuer: caName,
        subject: srvName,
        notBefore: now,
        notAfter: oneYearLater,
        publicKey: srvPub,
        extensions: [
            buildBasicConstraints(false),
            buildKeyUsage(0xa0), // digitalSignature + keyEncipherment
            buildSAN(['api.anthropic.com']),
        ]
    });

    const srvSig = signTBS(srvTBS, caPriv); // signed by CA
    const srvCertDER = buildCertificate(srvTBS, srvSig);

    fs.writeFileSync(path.join(CERTS_DIR, 'server.key'), srvPriv.export({ type: 'pkcs8', format: 'pem' }));
    fs.writeFileSync(path.join(CERTS_DIR, 'server.crt'), toPEM(srvCertDER, 'CERTIFICATE'));

    console.log('[evo-tls-proxy] ✅ Server cert generated: certs/server.key, certs/server.crt');
    console.log('[evo-tls-proxy] Done. All certificates are in certs/ directory.');
}

main();

#!/usr/bin/env node
import crypto from 'node:crypto';
import net from 'node:net';
import process from 'node:process';

const endpoint = process.env.HULA_WS_ENDPOINT || 'ws://127.0.0.1:19778/ws/ai-node';
const secret = process.env.HULA_AI_JWT_SECRET || 'ai-node-secret';
const nodeId = process.env.HULA_NODE_ID || 'node_dev_001';
const ownerId = Number(process.env.HULA_OWNER_ID || '10001');
const aiUserId = Number(process.env.HULA_AI_USER_ID || '20001');
const mode = (process.env.HULA_MODE || 'private').toLowerCase();

function base64url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function signJwt(payload, jwtSecret) {
  const header = { alg: 'HS256', typ: 'JWT' };
  const headerPart = base64url(JSON.stringify(header));
  const payloadPart = base64url(JSON.stringify(payload));
  const data = `${headerPart}.${payloadPart}`;
  const sig = crypto.createHmac('sha256', jwtSecret).update(data).digest('base64')
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${data}.${sig}`;
}

function parseStatusCode(resp) {
  const firstLine = resp.split('\r\n', 1)[0] || '';
  const m = firstLine.match(/HTTP\/1\.[01]\s+(\d{3})/i);
  return m ? Number(m[1]) : 0;
}

const nowSec = Math.floor(Date.now() / 1000);
const payload = {
  nodeId,
  ownerId,
  aiUserId,
  mode,
  iat: nowSec,
  exp: nowSec + 3600,
  jti: `dev-${Date.now()}`,
};

const token = signJwt(payload, secret);
const target = new URL(endpoint);
const pathname = `${target.pathname}?nodeId=${encodeURIComponent(nodeId)}&ownerId=${ownerId}&mode=${encodeURIComponent(mode)}&aiUserId=${aiUserId}&clientVersion=0.1.0&capabilities=chat`;
const host = target.hostname;
const port = Number(target.port || (target.protocol === 'wss:' ? 443 : 80));
const key = crypto.randomBytes(16).toString('base64');

console.log('[hula-ai-node] handshake to', `${target.protocol}//${host}:${port}${pathname}`);

const socket = net.createConnection({ host, port });
let buffer = '';
let done = false;

const timeout = setTimeout(() => {
  if (!done) {
    console.error('[hula-ai-node] timeout');
    socket.destroy();
    process.exit(2);
  }
}, 8000);

socket.on('connect', () => {
  const req = [
    `GET ${pathname} HTTP/1.1`,
    `Host: ${host}:${port}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Key: ${key}`,
    'Sec-WebSocket-Version: 13',
    `x-ai-token: ${token}`,
    '',
    '',
  ].join('\r\n');
  socket.write(req);
});

socket.on('data', (chunk) => {
  buffer += chunk.toString('utf8');
  if (buffer.includes('\r\n\r\n')) {
    done = true;
    clearTimeout(timeout);
    const headerText = buffer.slice(0, buffer.indexOf('\r\n\r\n'));
    const code = parseStatusCode(headerText);
    console.log('[hula-ai-node] response:\n' + headerText);
    socket.end();
    if (code === 101) {
      console.log('[hula-ai-node] websocket upgrade success');
      process.exit(0);
    }
    console.error('[hula-ai-node] websocket upgrade failed, status=' + code);
    process.exit(1);
  }
});

socket.on('error', (err) => {
  done = true;
  clearTimeout(timeout);
  console.error('[hula-ai-node] error:', err.message);
  process.exit(1);
});

socket.on('end', () => {
  if (!done) {
    done = true;
    clearTimeout(timeout);
    console.error('[hula-ai-node] connection ended before handshake complete');
    process.exit(1);
  }
});

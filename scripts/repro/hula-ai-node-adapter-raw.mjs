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
const runSeconds = Number(process.env.HULA_RUN_SECONDS || '30');

function b64url(v) {
  return Buffer.from(v).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function signJwt(payload, jwtSecret) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(payload));
  const data = `${header}.${body}`;
  const sig = crypto.createHmac('sha256', jwtSecret).update(data).digest('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${data}.${sig}`;
}

function makeClientTextFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  const mask = crypto.randomBytes(4);

  let header;
  if (len < 126) {
    header = Buffer.from([0x81, 0x80 | len]);
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    throw new Error('payload too large for demo');
  }

  const masked = Buffer.alloc(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payload[i] ^ mask[i % 4];
  }
  return Buffer.concat([header, mask, masked]);
}

function decodeFrames(buffer) {
  const frames = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const b1 = buffer[offset];
    const b2 = buffer[offset + 1];
    const opcode = b1 & 0x0f;
    const masked = (b2 & 0x80) !== 0;
    let len = b2 & 0x7f;
    let head = 2;

    if (len === 126) {
      if (offset + 4 > buffer.length) break;
      len = buffer.readUInt16BE(offset + 2);
      head = 4;
    } else if (len === 127) {
      // not used in this demo
      break;
    }

    const maskBytes = masked ? 4 : 0;
    const frameSize = head + maskBytes + len;
    if (offset + frameSize > buffer.length) break;

    let payload = buffer.subarray(offset + head + maskBytes, offset + frameSize);
    if (masked) {
      const mask = buffer.subarray(offset + head, offset + head + 4);
      const unmasked = Buffer.alloc(payload.length);
      for (let i = 0; i < payload.length; i++) {
        unmasked[i] = payload[i] ^ mask[i % 4];
      }
      payload = unmasked;
    }

    frames.push({ opcode, payload });
    offset += frameSize;
  }

  return { frames, rest: buffer.subarray(offset) };
}

const now = Math.floor(Date.now() / 1000);
const token = signJwt({
  nodeId,
  ownerId,
  aiUserId,
  mode,
  iat: now,
  exp: now + 3600,
  jti: `raw-${Date.now()}`,
}, secret);

const target = new URL(endpoint);
const path = `${target.pathname}?nodeId=${encodeURIComponent(nodeId)}&ownerId=${ownerId}&mode=${encodeURIComponent(mode)}&aiUserId=${aiUserId}&clientVersion=0.2.0&capabilities=chat`;
const host = target.hostname;
const port = Number(target.port || (target.protocol === 'wss:' ? 443 : 80));
const wsKey = crypto.randomBytes(16).toString('base64');

const socket = net.createConnection({ host, port });
let handshaked = false;
let headerBuffer = '';
let frameBuffer = Buffer.alloc(0);

console.log(`[hula-ai-raw] connect ${host}:${port}${path}`);

function sendJson(obj) {
  if (!handshaked) return;
  socket.write(makeClientTextFrame(JSON.stringify(obj)));
}

function sendDemoReply(req) {
  const streamId = `str_${Date.now()}`;
  const requestId = req.requestId || `req_${Date.now()}`;
  sendJson({ type: 'ai_reply_chunk', requestId, streamId, seq: 1, content: '收到请求，正在处理。', isFinal: false, timestamp: Date.now() });
  sendJson({ type: 'ai_reply_chunk', requestId, streamId, seq: 2, content: '这是来自 raw adapter 的测试回复。', isFinal: false, timestamp: Date.now() });
  sendJson({ type: 'ai_reply_chunk', requestId, streamId, seq: 3, content: '', isFinal: true, timestamp: Date.now() });
}

socket.on('connect', () => {
  const req = [
    `GET ${path} HTTP/1.1`,
    `Host: ${host}:${port}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Key: ${wsKey}`,
    'Sec-WebSocket-Version: 13',
    `x-ai-token: ${token}`,
    '',
    '',
  ].join('\r\n');
  socket.write(req);
});

socket.on('data', (chunk) => {
  if (!handshaked) {
    headerBuffer += chunk.toString('utf8');
    const idx = headerBuffer.indexOf('\r\n\r\n');
    if (idx === -1) return;

    const headers = headerBuffer.slice(0, idx);
    const status = /HTTP\/1\.[01]\s+(\d{3})/.exec(headers)?.[1];
    if (status !== '101') {
      console.error('[hula-ai-raw] handshake failed:\n' + headers);
      process.exit(1);
    }

    console.log('[hula-ai-raw] handshake success');
    handshaked = true;

    const rest = Buffer.from(headerBuffer.slice(idx + 4), 'utf8');
    if (rest.length) frameBuffer = Buffer.concat([frameBuffer, rest]);

    sendJson({ type: 'ai_heartbeat', timestamp: Date.now() });
    setInterval(() => sendJson({ type: 'ai_heartbeat', timestamp: Date.now() }), 30_000).unref();
    setTimeout(() => {
      console.log('[hula-ai-raw] demo finished, closing');
      socket.end();
      process.exit(0);
    }, runSeconds * 1000).unref();
    return;
  }

  frameBuffer = Buffer.concat([frameBuffer, chunk]);
  const { frames, rest } = decodeFrames(frameBuffer);
  frameBuffer = rest;

  for (const frame of frames) {
    if (frame.opcode === 0x1) {
      const text = frame.payload.toString('utf8');
      console.log('[hula-ai-raw] recv', text);
      try {
        const msg = JSON.parse(text);
        if (msg.type === 'ai_request') {
          sendDemoReply(msg);
        }
      } catch {
        // ignore
      }
    } else if (frame.opcode === 0x8) {
      console.log('[hula-ai-raw] server close');
      socket.end();
      process.exit(0);
    }
  }
});

socket.on('error', (err) => {
  console.error('[hula-ai-raw] error:', err.message);
  process.exit(1);
});

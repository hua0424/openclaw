/**
 * HuLa AI Node WebSocket Client
 * Connects directly to HuLa server's /ws/ai-node endpoint
 */
import WebSocket from 'ws'
import crypto from 'node:crypto'
import type { HulaAiNodeConfig, AiNodeInboundMsg, AiNodeRequestMsg } from './types.js'

export type AiNodeClientOptions = {
  config: HulaAiNodeConfig
  gatewayVersion: string
  log: (msg: string) => void
  error: (msg: string) => void
  onAiRequest: (request: AiNodeRequestMsg) => void
  onConnected?: () => void
  onDisconnected?: () => void
}

const RECONNECT_BASE_MS = 1000
const RECONNECT_MAX_MS = 30000
const HEARTBEAT_INTERVAL_MS = 25000

function base64url(input: string | Buffer): string {
  const buf = typeof input === 'string' ? Buffer.from(input) : input
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_')
}

function signJwt(payload: Record<string, unknown>, secret: string): string {
  const header = { alg: 'HS256', typ: 'JWT' }
  const headerPart = base64url(JSON.stringify(header))
  const payloadPart = base64url(JSON.stringify(payload))
  const data = `${headerPart}.${payloadPart}`
  const signature = crypto.createHmac('sha256', secret).update(data).digest('base64')
  const sigPart = base64url(signature)
  return `${data}.${sigPart}`
}

export class AiNodeClient {
  private ws: WebSocket | null = null
  private reconnectAttempt = 0
  private reconnectTimer: NodeJS.Timeout | null = null
  private heartbeatTimer: NodeJS.Timeout | null = null
  private destroyed = false

  constructor(private opts: AiNodeClientOptions) {}

  async connect(): Promise<void> {
    if (this.destroyed) return

    const { config } = this.opts
    if (!config.wsEndpoint || !config.jwtSecret || !config.nodeId || !config.ownerId) {
      this.opts.error('[HuLa AiNode] Missing required config: wsEndpoint, jwtSecret, nodeId, ownerId')
      return
    }

    // Generate JWT token
    const nowSec = Math.floor(Date.now() / 1000)
    const token = signJwt({
      nodeId: config.nodeId,
      ownerId: config.ownerId,
      aiUserId: config.aiUserId,
      mode: config.mode || 'private',
      iat: nowSec,
      exp: nowSec + 3600,
      jti: `oc-${Date.now()}`,
    }, config.jwtSecret)

    // Build WebSocket URL with query params
    const url = new URL(config.wsEndpoint)
    url.searchParams.set('nodeId', config.nodeId)
    url.searchParams.set('ownerId', String(config.ownerId))
    url.searchParams.set('mode', config.mode || 'private')
    if (config.aiUserId) {
      url.searchParams.set('aiUserId', String(config.aiUserId))
    }
    url.searchParams.set('clientVersion', '1.0.0')
    url.searchParams.set('capabilities', 'chat')

    const wsUrl = url.toString()
    this.opts.log(`[HuLa AiNode] Connecting to ${wsUrl}`)

    try {
      this.ws = new WebSocket(wsUrl, {
        headers: {
          'x-ai-token': token,
        },
      })
    } catch (err) {
      this.opts.error(`[HuLa AiNode] Failed to create WebSocket: ${err}`)
      this.scheduleReconnect()
      return
    }

    this.ws.on('open', () => {
      this.reconnectAttempt = 0
      this.opts.log(`[HuLa AiNode] ✅ Connected: nodeId=${config.nodeId}, ownerId=${config.ownerId}, aiUserId=${config.aiUserId}`)
      this.opts.onConnected?.()
      this.startHeartbeat()
    })

    this.ws.on('message', (data) => {
      try {
        const msg: AiNodeInboundMsg = JSON.parse(data.toString())
        this.handleMessage(msg)
      } catch (err) {
        this.opts.error(`[HuLa AiNode] Invalid JSON: ${err}`)
      }
    })

    this.ws.on('close', (code, reason) => {
      this.stopHeartbeat()
      this.opts.log(`[HuLa AiNode] Disconnected (code=${code}, reason=${reason.toString()})`)
      this.opts.onDisconnected?.()
      if (!this.destroyed) {
        this.scheduleReconnect()
      }
    })

    this.ws.on('error', (err) => {
      this.opts.error(`[HuLa AiNode] WS error: ${err.message}`)
    })
  }

  disconnect(): void {
    this.destroyed = true
    this.stopHeartbeat()
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.ws) {
      this.ws.close(1000, 'shutdown')
      this.ws = null
    }
  }

  /**
   * Send an AI reply chunk back to HuLa server
   */
  sendReplyChunk(requestId: string, content: string, seq: number, isFinal: boolean): void {
    this.send({
      type: 'ai_reply_chunk',
      requestId,
      seq,
      content,
      isFinal,
      timestamp: Date.now(),
    })
  }

  /**
   * Send an error response
   */
  sendError(requestId: string, code: string, message: string): void {
    this.send({
      type: 'ai_error',
      requestId,
      code,
      message,
      timestamp: Date.now(),
    })
  }

  get isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN
  }

  // =================== Private ===================

  private send(data: Record<string, unknown>): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data))
    }
  }

  private handleMessage(msg: AiNodeInboundMsg): void {
    switch (msg.type) {
      case 'ai_request':
        this.opts.log(`[HuLa AiNode] 📥 ai_request: requestId=${msg.requestId}, content="${msg.content?.slice(0, 50)}..."`)
        this.opts.onAiRequest(msg)
        break

      case 'ai_heartbeat':
        // Heartbeat received, already handled by WS ping/pong
        break

      default:
        this.opts.log(`[HuLa AiNode] Unknown message type: ${msg.type}`)
    }
  }

  private scheduleReconnect(): void {
    if (this.destroyed) return

    const delay = Math.min(
      RECONNECT_BASE_MS * Math.pow(2, this.reconnectAttempt),
      RECONNECT_MAX_MS,
    )
    const jitter = delay * 0.3 * (Math.random() * 2 - 1)
    const wait = Math.max(500, delay + jitter)

    this.reconnectAttempt++
    this.opts.log(`[HuLa AiNode] Reconnecting in ${Math.round(wait)}ms (attempt ${this.reconnectAttempt})`)

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, wait)
  }

  private startHeartbeat(): void {
    this.stopHeartbeat()
    this.heartbeatTimer = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.send({ type: 'ai_heartbeat', timestamp: Date.now() })
      }
    }, HEARTBEAT_INTERVAL_MS)
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }
}

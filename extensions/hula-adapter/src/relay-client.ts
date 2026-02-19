import WebSocket from 'ws'
import crypto from 'node:crypto'
import type { HulaAdapterConfig, RelayInboundMsg } from './types.js'

export type RelayClientOptions = {
  config: HulaAdapterConfig
  gatewayVersion: string
  log: (msg: string) => void
  error: (msg: string) => void
  onClientMessage: (clientId: string, payload: any) => void
  onClientPaired: (clientId: string, clientName: string, platform: string) => void
}

const RECONNECT_BASE_MS = 1000
const RECONNECT_MAX_MS = 30000
const HEARTBEAT_INTERVAL_MS = 30000
const GATEWAY_ID_FILE = '.hula-adapter-gateway-id'

export class RelayClient {
  private ws: WebSocket | null = null
  private gatewayId: string
  private reconnectAttempt = 0
  private reconnectTimer: NodeJS.Timeout | null = null
  private heartbeatTimer: NodeJS.Timeout | null = null
  private destroyed = false
  private pairingCode: string | null = null

  constructor(private opts: RelayClientOptions) {
    this.gatewayId = this.loadOrGenerateId()
  }

  async connect(): Promise<void> {
    if (this.destroyed) return

    const url = this.opts.config.relayUrl
    if (!url) {
      this.opts.error('[HuLa Adapter] No relayUrl configured')
      return
    }

    this.opts.log(`[HuLa Adapter] Connecting to Relay: ${url}`)

    try {
      this.ws = new WebSocket(url)
    } catch (err) {
      this.opts.error(`[HuLa Adapter] Failed to create WebSocket: ${err}`)
      this.scheduleReconnect()
      return
    }

    this.ws.on('open', () => {
      this.reconnectAttempt = 0
      this.opts.log('[HuLa Adapter] Connected to Relay Server')

      // Register
      this.send({
        type: 'register',
        gatewayId: this.gatewayId,
        name: this.opts.config.gatewayName || 'OpenClaw',
        version: this.opts.gatewayVersion,
        token: this.opts.config.relayToken || undefined,
      })

      // Start heartbeat
      this.startHeartbeat()
    })

    this.ws.on('message', (data) => {
      try {
        const msg: RelayInboundMsg = JSON.parse(data.toString())
        this.handleMessage(msg)
      } catch {
        this.opts.error('[HuLa Adapter] Invalid JSON from Relay')
      }
    })

    this.ws.on('close', (code, reason) => {
      this.stopHeartbeat()
      this.opts.log(`[HuLa Adapter] Relay disconnected (code=${code}, reason=${reason.toString()})`)
      if (!this.destroyed) {
        this.scheduleReconnect()
      }
    })

    this.ws.on('error', (err) => {
      this.opts.error(`[HuLa Adapter] Relay WS error: ${err.message}`)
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

  sendToClient(clientId: string, payload: any): void {
    this.send({
      type: 'gateway_message',
      clientId,
      payload,
    })
  }

  broadcastToClients(payload: any): void {
    this.send({
      type: 'gateway_message',
      clientId: '*',
      payload,
    })
  }

  get currentPairingCode(): string | null {
    return this.pairingCode
  }

  get isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN
  }

  // =================== Private ===================

  private handleMessage(msg: RelayInboundMsg): void {
    switch (msg.type) {
      case 'registered':
        this.pairingCode = msg.pairingCode
        this.printPairingBanner(msg.pairingCode, msg.codeExpiresAt)
        if (msg.existingClients.length > 0) {
          const names = msg.existingClients.map(c => `${c.name}(${c.platform})`).join(', ')
          this.opts.log(`[HuLa Adapter] Paired clients: ${names}`)
        }
        break

      case 'pairing_code_refresh':
        this.pairingCode = msg.pairingCode
        this.opts.log(`[HuLa Adapter] New pairing code: ${msg.pairingCode} (expires ${new Date(msg.codeExpiresAt).toLocaleTimeString()})`)
        break

      case 'client_paired':
        this.opts.log(`[HuLa Adapter] ✅ New client paired: ${msg.clientName} (${msg.platform})`)
        this.opts.onClientPaired(msg.clientId, msg.clientName, msg.platform)
        break

      case 'client_message':
        this.opts.onClientMessage(msg.clientId, msg.payload)
        break

      case 'error':
        this.opts.error(`[HuLa Adapter] Relay error: ${msg.message}`)
        break
    }
  }

  private printPairingBanner(code: string, expiresAt: number): void {
    const expiry = new Date(expiresAt).toLocaleTimeString()
    const lines = [
      '',
      '╔══════════════════════════════════════════╗',
      '║       HuLa Adapter — Relay Connected     ║',
      '║                                          ║',
      `║   配对码 (Pairing Code):  ${code}          ║`,
      `║   有效期至: ${expiry.padEnd(28)}║`,
      '║                                          ║',
      '║   在 HuLa 客户端输入此配对码完成绑定     ║',
      '╚══════════════════════════════════════════╝',
      '',
    ]
    for (const line of lines) {
      this.opts.log(line)
    }
  }

  private send(data: any): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data))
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
    this.opts.log(`[HuLa Adapter] Reconnecting in ${Math.round(wait)}ms (attempt ${this.reconnectAttempt})`)

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, wait)
  }

  private startHeartbeat(): void {
    this.stopHeartbeat()
    this.heartbeatTimer = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.ping()
      }
    }, HEARTBEAT_INTERVAL_MS)
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  private loadOrGenerateId(): string {
    // Try to load from env or generate a stable ID
    const envId = process.env.HULA_GATEWAY_ID
    if (envId) return envId

    // Use a deterministic ID based on hostname + install path for stability
    const hostname = require('node:os').hostname()
    const stateDir = process.env.OPENCLAW_STATE_DIR || process.env.HOME || '/tmp'
    const seed = `hula-adapter:${hostname}:${stateDir}`
    return crypto.createHash('sha256').update(seed).digest('hex').slice(0, 16)
  }
}

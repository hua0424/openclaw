/**
 * HuLa AI Node protocol message types
 */

/** Inbound messages from HuLa server */
export interface AiNodeRequestMsg {
  type: 'ai_request'
  requestId: string
  msgId?: string
  fromUserId: string
  toNodeId: string
  roomId: string
  content: string
  timestamp: number
}

export interface AiNodeHeartbeatMsg {
  type: 'ai_heartbeat'
  timestamp: number
}

export type AiNodeInboundMsg = AiNodeRequestMsg | AiNodeHeartbeatMsg

/** HuLa adapter config for direct AI Node connection */
export interface HulaAiNodeConfig {
  /** WebSocket endpoint (e.g., ws://huahome.top:19778/ws/ai-node) */
  wsEndpoint?: string
  /** JWT secret for token signing (default from HuLa server: ai-node-secret) */
  jwtSecret?: string
  /** Unique node ID for this connection */
  nodeId?: string
  /** Owner user ID (the HuLa user who owns this AI) */
  ownerId?: number
  /** AI user ID (the bot account) */
  aiUserId?: number
  /** Connection mode (private/production) */
  mode?: string
}

/** Legacy relay config (deprecated) */
export interface HulaRelayConfig {
  relayUrl?: string
  gatewayName?: string
  relayToken?: string
  dmPolicy?: 'open' | 'pairing'
}

/** Combined config - prefers direct AI Node, falls back to relay */
export type HulaAdapterConfig = HulaAiNodeConfig | HulaRelayConfig

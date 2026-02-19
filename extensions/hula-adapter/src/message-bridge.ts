/**
 * Message bridge: translates between HuLa client messages and
 * OpenClaw's inbound/outbound message pipeline.
 */
import {
  createReplyPrefixContext,
  createTypingCallbacks,
  type PluginRuntime,
  type ReplyPayload,
} from 'openclaw/plugin-sdk'
import type { RelayClient } from './relay-client.js'
import type { HulaAdapterConfig } from './types.js'

export type MessageBridgeOptions = {
  runtime: PluginRuntime
  relay: RelayClient
  config: HulaAdapterConfig
  getCfg: () => any  // Get current OpenClaw config
  log: (msg: string) => void
  error: (msg: string) => void
}

export class MessageBridge {
  private runtime: PluginRuntime
  private relay: RelayClient
  private config: HulaAdapterConfig
  private getCfg: () => any
  private log: (msg: string) => void
  private error: (msg: string) => void

  constructor(opts: MessageBridgeOptions) {
    this.runtime = opts.runtime
    this.relay = opts.relay
    this.config = opts.config
    this.getCfg = opts.getCfg
    this.log = opts.log
    this.error = opts.error
  }

  /**
   * Handle an inbound message from a HuLa client (via Relay).
   * Injects it into the OpenClaw message processing pipeline.
   */
  async handleClientMessage(clientId: string, payload: any): Promise<void> {
    try {
      const cfg = this.getCfg()
      const core = this.runtime

      // Extract message text from the payload
      const text = this.extractMessageText(payload)
      if (!text) {
        this.log(`[HuLa Bridge] Empty message from client ${clientId}, skipping`)
        return
      }

      // Resolve agent route for this client
      const route = core.channel.routing.resolveAgentRoute({
        cfg,
        channel: 'hula',
        peer: {
          kind: 'direct',
          id: clientId,
        },
      })

      const envelopeOptions = core.channel.reply.resolveEnvelopeFormatOptions(cfg)
      const senderName = payload.senderName || clientId

      const body = core.channel.reply.formatAgentEnvelope({
        channel: 'HuLa',
        from: clientId,
        timestamp: new Date(),
        envelope: envelopeOptions,
        body: `${senderName}: ${text}`,
      })

      // Build media payload if attachments present
      const mediaPayload = this.extractMediaPayload(payload)

      const inboundCtx = core.channel.reply.finalizeInboundContext({
        Body: body,
        BodyForAgent: text,
        RawBody: text,
        CommandBody: text,
        From: `hula:${clientId}`,
        To: `hula:${clientId}`,
        SessionKey: route.sessionKey,
        AccountId: route.accountId,
        ChatType: 'direct' as const,
        SenderName: senderName,
        SenderId: clientId,
        Provider: 'hula' as any,
        Surface: 'hula' as any,
        MessageSid: payload.id || `hula-${Date.now()}`,
        Timestamp: Date.now(),
        WasMentioned: true,       // Always treat as mentioned (DM)
        CommandAuthorized: true,   // All paired clients are authorized
        OriginatingChannel: 'hula' as any,
        OriginatingTo: `hula:${clientId}`,
        ...mediaPayload,
      })

      // Create reply dispatcher using OpenClaw's standard pattern
      const { dispatcher, replyOptions, markDispatchIdle } =
        this.createReplyDispatcher(clientId, cfg, route)

      this.log(`[HuLa Bridge] Dispatching message from ${clientId} to agent (session=${route.sessionKey})`)

      await core.channel.reply.dispatchReplyFromConfig({
        ctx: inboundCtx,
        cfg,
        dispatcher,
        replyOptions,
      })

      markDispatchIdle()
    } catch (err) {
      this.error(`[HuLa Bridge] Failed to handle client message: ${err}`)
    }
  }

  /**
   * Create a reply dispatcher following OpenClaw's standard pattern.
   * Uses createReplyDispatcherWithTyping for proper integration.
   */
  private createReplyDispatcher(clientId: string, cfg: any, route: any) {
    const relay = this.relay
    const core = this.runtime
    const log = this.log

    const prefixContext = createReplyPrefixContext({ cfg, agentId: route.agentId })

    const textChunkLimit = core.channel.text.resolveTextChunkLimit(cfg, 'hula')
    const chunkMode = core.channel.text.resolveChunkMode(cfg, 'hula')

    // HuLa doesn't need typing indicators over relay
    const typingCallbacks = createTypingCallbacks({
      start: async () => {
        relay.sendToClient(clientId, { type: 'agent_typing', timestamp: Date.now() })
      },
      stop: async () => {},
      onStartError: () => {},
      onStopError: () => {},
    })

    const { dispatcher, replyOptions, markDispatchIdle } =
      core.channel.reply.createReplyDispatcherWithTyping({
        responsePrefix: prefixContext.responsePrefix,
        responsePrefixContextProvider: prefixContext.responsePrefixContextProvider,
        humanDelay: core.channel.reply.resolveHumanDelayConfig(cfg, route.agentId),
        onReplyStart: typingCallbacks.onReplyStart,
        deliver: async (payload: ReplyPayload) => {
          const text = payload.text ?? ''
          if (!text.trim()) return

          const chunks = core.channel.text.chunkTextWithMode(text, textChunkLimit, chunkMode)
          log(`[HuLa Bridge] Delivering ${chunks.length} chunk(s) to client ${clientId}`)

          for (const chunk of chunks) {
            relay.sendToClient(clientId, {
              type: 'agent_reply',
              text: chunk,
              timestamp: Date.now(),
            })
          }

          // Also send media if present
          if (payload.mediaUrl) {
            relay.sendToClient(clientId, {
              type: 'agent_media',
              mediaPath: payload.mediaUrl,
              timestamp: Date.now(),
            })
          }
        },
        onError: (err, info) => {
          log(`[HuLa Bridge] ${info.kind} reply error: ${err}`)
        },
        onIdle: typingCallbacks.onIdle,
      })

    return {
      dispatcher,
      replyOptions: {
        ...replyOptions,
        onModelSelected: prefixContext.onModelSelected,
      },
      markDispatchIdle,
    }
  }

  /**
   * Extract text from a client message payload.
   */
  private extractMessageText(payload: any): string | null {
    if (!payload) return null
    if (typeof payload === 'string') return payload
    if (typeof payload.text === 'string') return payload.text
    if (typeof payload.message === 'string') return payload.message

    // OpenClaw protocol frame
    if (payload.type === 'req' && payload.method === 'agent' && payload.params?.message) {
      return payload.params.message
    }
    if (payload.type === 'req' && payload.method === 'command' && payload.params?.text) {
      return payload.params.text
    }

    return null
  }

  /**
   * Extract media paths from attachments if present.
   */
  private extractMediaPayload(payload: any): Record<string, any> {
    if (!payload?.attachments?.length) return {}
    const first = payload.attachments[0]
    return {
      MediaPath: first?.path || first?.url,
      MediaType: first?.mimeType,
    }
  }
}

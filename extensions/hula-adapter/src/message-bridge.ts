/**
 * Message bridge: translates between HuLa AI Node messages and
 * OpenClaw's inbound/outbound message pipeline.
 */
import {
  createReplyPrefixContext,
  createTypingCallbacks,
  type PluginRuntime,
  type ReplyPayload,
} from 'openclaw/plugin-sdk'
import type { AiNodeClient } from './ai-node-client.js'
import type { HulaAiNodeConfig, AiNodeRequestMsg } from './types.js'

export type MessageBridgeOptions = {
  runtime: PluginRuntime
  aiNode: AiNodeClient
  config: HulaAiNodeConfig
  getCfg: () => any  // Get current OpenClaw config
  log: (msg: string) => void
  error: (msg: string) => void
}

export class MessageBridge {
  private runtime: PluginRuntime
  private aiNode: AiNodeClient
  private config: HulaAiNodeConfig
  private getCfg: () => any
  private log: (msg: string) => void
  private error: (msg: string) => void
  private pendingRequests = new Map<string, { request: AiNodeRequestMsg; seq: number }>()

  constructor(opts: MessageBridgeOptions) {
    this.runtime = opts.runtime
    this.aiNode = opts.aiNode
    this.config = opts.config
    this.getCfg = opts.getCfg
    this.log = opts.log
    this.error = opts.error
  }

  /**
   * Handle an inbound AI request from HuLa server.
   * Injects it into the OpenClaw message processing pipeline.
   */
  async handleAiRequest(request: AiNodeRequestMsg): Promise<void> {
    try {
      const cfg = this.getCfg()
      const core = this.runtime

      const text = request.content?.trim()
      if (!text) {
        this.log(`[HuLa Bridge] Empty message in request ${request.requestId}, skipping`)
        return
      }

      // Track this request for streaming responses
      this.pendingRequests.set(request.requestId, { request, seq: 0 })

      // Resolve agent route - use the owner as the peer
      const ownerId = String(this.config.ownerId)
      const route = core.channel.routing.resolveAgentRoute({
        cfg,
        channel: 'hula',
        peer: {
          kind: 'direct',
          id: ownerId,
        },
      })

      const envelopeOptions = core.channel.reply.resolveEnvelopeFormatOptions(cfg)
      const senderName = `user_${request.fromUserId}`

      const body = core.channel.reply.formatAgentEnvelope({
        channel: 'HuLa',
        from: ownerId,
        timestamp: new Date(request.timestamp),
        envelope: envelopeOptions,
        body: `${senderName}: ${text}`,
      })

      const inboundCtx = core.channel.reply.finalizeInboundContext({
        Body: body,
        BodyForAgent: text,
        RawBody: text,
        CommandBody: text,
        From: `hula:${ownerId}`,
        To: `hula:${ownerId}`,
        SessionKey: route.sessionKey,
        AccountId: route.accountId,
        ChatType: 'direct' as const,
        SenderName: senderName,
        SenderId: request.fromUserId,
        Provider: 'hula' as any,
        Surface: 'hula' as any,
        MessageSid: request.msgId || request.requestId,
        Timestamp: request.timestamp,
        WasMentioned: true,
        CommandAuthorized: true,
        OriginatingChannel: 'hula' as any,
        OriginatingTo: `hula:${ownerId}`,
        // Custom fields for tracking
        Extra: {
          requestId: request.requestId,
          roomId: request.roomId,
          fromUserId: request.fromUserId,
        },
      })

      // Create reply dispatcher
      const { dispatcher, replyOptions, markDispatchIdle } =
        this.createReplyDispatcher(request, cfg, route)

      this.log(`[HuLa Bridge] Dispatching ai_request ${request.requestId} to agent (session=${route.sessionKey})`)

      await core.channel.reply.dispatchReplyFromConfig({
        ctx: inboundCtx,
        cfg,
        dispatcher,
        replyOptions,
      })

      markDispatchIdle()
    } catch (err) {
      this.error(`[HuLa Bridge] Failed to handle ai_request: ${err}`)
      // Send error back to HuLa
      this.aiNode.sendError(request.requestId, 'PROCESSING_ERROR', String(err))
    }
  }

  /**
   * Create a reply dispatcher following OpenClaw's standard pattern.
   */
  private createReplyDispatcher(request: AiNodeRequestMsg, cfg: any, route: any) {
    const aiNode = this.aiNode
    const core = this.runtime
    const log = this.log
    const pendingRequests = this.pendingRequests

    const prefixContext = createReplyPrefixContext({ cfg, agentId: route.agentId })

    const textChunkLimit = core.channel.text.resolveTextChunkLimit(cfg, 'hula')
    const chunkMode = core.channel.text.resolveChunkMode(cfg, 'hula')

    const { dispatcher, replyOptions, markDispatchIdle } =
      core.channel.reply.createReplyDispatcherWithTyping({
        responsePrefix: prefixContext.responsePrefix,
        responsePrefixContextProvider: prefixContext.responsePrefixContextProvider,
        humanDelay: core.channel.reply.resolveHumanDelayConfig(cfg, route.agentId),
        onReplyStart: async () => {},
        deliver: async (payload: ReplyPayload) => {
          const text = payload.text ?? ''
          if (!text.trim()) return

          const chunks = core.channel.text.chunkTextWithMode(text, textChunkLimit, chunkMode)
          log(`[HuLa Bridge] Sending ${chunks.length} chunk(s) for request ${request.requestId}`)

          const pending = pendingRequests.get(request.requestId)
          let seq = pending ? pending.seq : 0

          for (const chunk of chunks) {
            seq++
            aiNode.sendReplyChunk(request.requestId, chunk, seq, false)
            // Small delay between chunks for streaming effect
            await new Promise(r => setTimeout(r, 50))
          }

          // Send final chunk
          aiNode.sendReplyChunk(request.requestId, '', seq, true)
          pendingRequests.delete(request.requestId)
        },
        onError: (err, info) => {
          log(`[HuLa Bridge] ${info.kind} reply error: ${err}`)
          aiNode.sendError(request.requestId, 'AGENT_ERROR', String(err))
        },
        onIdle: async () => {},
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
}

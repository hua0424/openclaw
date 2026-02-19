/**
 * HuLa AI Node Adapter Plugin
 * Connects OpenClaw directly to HuLa server's /ws/ai-node endpoint
 */
import type { OpenClawPluginApi } from 'openclaw/plugin-sdk'
import { emptyPluginConfigSchema } from 'openclaw/plugin-sdk'
import { hulaPlugin } from './src/channel.js'
import { AiNodeClient } from './src/ai-node-client.js'
import { MessageBridge } from './src/message-bridge.js'
import type { HulaAiNodeConfig, AiNodeRequestMsg } from './src/types.js'

export { hulaPlugin } from './src/channel.js'

let aiNodeClient: AiNodeClient | null = null
let messageBridge: MessageBridge | null = null

const plugin = {
  id: 'hula-adapter',
  name: 'HuLa AI Node Adapter',
  description: 'Connects OpenClaw directly to HuLa IM server via /ws/ai-node',
  configSchema: emptyPluginConfigSchema(),

  register(api: OpenClawPluginApi) {
    const log = api.logger?.info ?? console.log
    const error = api.logger?.error ?? console.error

    // Register the HuLa channel
    api.registerChannel({ plugin: hulaPlugin })

    // Start AI Node connection when gateway starts
    api.on('gateway_start', async (event, ctx) => {
      const cfg = api.config
      const hulaConfig: HulaAiNodeConfig = (cfg as any).channels?.hula ?? {}

      // Check for direct AI Node config
      if (!hulaConfig.wsEndpoint || !hulaConfig.jwtSecret || !hulaConfig.nodeId || !hulaConfig.ownerId) {
        log('[HuLa Adapter] Missing AI Node config (wsEndpoint, jwtSecret, nodeId, ownerId), skipping')
        return
      }

      log(`[HuLa Adapter] Starting AI Node connection: ${hulaConfig.wsEndpoint}`)
      log(`[HuLa Adapter]   nodeId: ${hulaConfig.nodeId}, ownerId: ${hulaConfig.ownerId}, aiUserId: ${hulaConfig.aiUserId}`)

      // Create AI Node client
      aiNodeClient = new AiNodeClient({
        config: hulaConfig,
        gatewayVersion: api.runtime.version,
        log,
        error,
        onAiRequest: (request: AiNodeRequestMsg) => {
          messageBridge?.handleAiRequest(request)
        },
        onConnected: () => {
          log('[HuLa Adapter] ✅ AI Node connected and ready')
        },
        onDisconnected: () => {
          log('[HuLa Adapter] ❌ AI Node disconnected')
        },
      })

      // Create message bridge
      messageBridge = new MessageBridge({
        runtime: api.runtime,
        aiNode: aiNodeClient,
        config: hulaConfig,
        getCfg: () => api.config,
        log,
        error,
      })

      // Connect to HuLa AI Node
      await aiNodeClient.connect()
    })

    // Disconnect when gateway stops
    api.on('gateway_stop', async () => {
      log('[HuLa Adapter] Gateway stopping, disconnecting AI Node')
      aiNodeClient?.disconnect()
      aiNodeClient = null
      messageBridge = null
    })

    log('[HuLa Adapter] Plugin registered')
  },
}

export default plugin

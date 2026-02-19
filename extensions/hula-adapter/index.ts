import type { OpenClawPluginApi } from 'openclaw/plugin-sdk'
import { emptyPluginConfigSchema } from 'openclaw/plugin-sdk'
import { hulaPlugin } from './src/channel.js'
import { RelayClient } from './src/relay-client.js'
import { MessageBridge } from './src/message-bridge.js'
import type { HulaAdapterConfig } from './src/types.js'

export { hulaPlugin } from './src/channel.js'

let relayClient: RelayClient | null = null
let messageBridge: MessageBridge | null = null

const plugin = {
  id: 'hula-adapter',
  name: 'HuLa Adapter',
  description: 'Connects OpenClaw to HuLa clients via Relay Server',
  configSchema: emptyPluginConfigSchema(),

  register(api: OpenClawPluginApi) {
    const log = api.logger?.info ?? console.log
    const error = api.logger?.error ?? console.error

    // Register the HuLa channel
    api.registerChannel({ plugin: hulaPlugin })

    // Start relay connection when gateway starts
    api.on('gateway_start', async (event, ctx) => {
      const cfg = api.config
      const hulaConfig: HulaAdapterConfig = (cfg as any).channels?.hula ?? {}

      if (!hulaConfig.relayUrl) {
        log('[HuLa Adapter] No relayUrl configured in channels.hula, skipping')
        return
      }

      log(`[HuLa Adapter] Starting with relay: ${hulaConfig.relayUrl}`)

      // Create relay client
      relayClient = new RelayClient({
        config: hulaConfig,
        gatewayVersion: api.runtime.version,
        log,
        error,
        onClientMessage: (clientId, payload) => {
          messageBridge?.handleClientMessage(clientId, payload)
        },
        onClientPaired: (clientId, clientName, platform) => {
          log(`[HuLa Adapter] Client paired: ${clientName} (${platform}) [${clientId}]`)
        },
      })

      // Create message bridge
      messageBridge = new MessageBridge({
        runtime: api.runtime,
        relay: relayClient,
        config: hulaConfig,
        getCfg: () => api.config,
        log,
        error,
      })

      // Connect to relay
      await relayClient.connect()
    })

    // Disconnect when gateway stops
    api.on('gateway_stop', async () => {
      log('[HuLa Adapter] Gateway stopping, disconnecting relay')
      relayClient?.disconnect()
      relayClient = null
      messageBridge = null
    })

    // Intercept outbound messages for the hula channel
    api.on('message_sending', async (event: any, ctx: any) => {
      if (event.channel !== 'hula') return undefined

      // Route the reply through the Relay → Client
      if (relayClient?.isConnected && event.to) {
        const clientId = event.to.replace(/^hula:/, '')
        relayClient.sendToClient(clientId, {
          type: 'agent_reply',
          text: event.text,
          timestamp: Date.now(),
        })
        return { handled: true }
      }

      return undefined
    })

    log('[HuLa Adapter] Plugin registered')
  },
}

export default plugin

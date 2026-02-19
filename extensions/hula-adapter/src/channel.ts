/**
 * HuLa channel plugin definition.
 * Registers as a channel in OpenClaw so messages can be routed through it.
 */
import type { ChannelPlugin, ChannelMeta } from 'openclaw/plugin-sdk'
import { DEFAULT_ACCOUNT_ID } from 'openclaw/plugin-sdk'

const meta: ChannelMeta = {
  id: 'hula',
  label: 'HuLa',
  selectionLabel: 'HuLa (AI Node)',
  docsPath: '/channels/hula',
  docsLabel: 'hula',
  blurb: 'HuLa IM AI Node - connects directly to HuLa server via /ws/ai-node',
  aliases: [],
  order: 80,
}

export const hulaPlugin: ChannelPlugin = {
  id: 'hula',
  meta,
  pairing: {
    idLabel: 'hulaOwnerId',
    normalizeAllowEntry: (entry: string) => entry.trim(),
  },
  capabilities: {
    chatTypes: ['direct'],
    polls: false,
    threads: false,
    media: true,
    reactions: false,
    edit: false,
    reply: false,
  },
  agentPrompt: {
    messageToolHints: () => [
      '- HuLa: replies are sent directly to HuLa IM via ai_reply_chunk protocol.',
    ],
  },
  reload: { configPrefixes: ['channels.hula'] },
  configSchema: {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        enabled: { type: 'boolean' },
        wsEndpoint: { type: 'string' },
        jwtSecret: { type: 'string' },
        nodeId: { type: 'string' },
        ownerId: { type: 'number' },
        aiUserId: { type: 'number' },
        mode: { type: 'string', enum: ['private', 'production'] },
      },
    },
  },
  config: {
    listAccountIds: () => [DEFAULT_ACCOUNT_ID],
    resolveAccount: (cfg: any) => {
      const hulaCfg = cfg.channels?.hula ?? {}
      const configured = !!(hulaCfg.wsEndpoint && hulaCfg.jwtSecret && hulaCfg.nodeId && hulaCfg.ownerId)
      return {
        accountId: DEFAULT_ACCOUNT_ID,
        enabled: hulaCfg.enabled ?? false,
        configured,
        config: hulaCfg,
      }
    },
    defaultAccountId: () => DEFAULT_ACCOUNT_ID,
    isConfigured: (account: any) => account.configured,
    describeAccount: (account: any) => ({
      accountId: account.accountId,
      enabled: account.enabled,
      configured: account.configured,
      wsEndpoint: account.config?.wsEndpoint,
      nodeId: account.config?.nodeId,
      ownerId: account.config?.ownerId,
    }),
  },
  messaging: {
    normalizeTarget: (raw: string) => raw,
  },
  status: {
    defaultRuntime: {
      accountId: DEFAULT_ACCOUNT_ID,
      running: false,
      lastStartAt: null,
      lastStopAt: null,
      lastError: null,
    },
    buildChannelSummary: ({ snapshot }: any) => ({
      configured: snapshot.configured ?? false,
      running: snapshot.running ?? false,
      lastStartAt: snapshot.lastStartAt ?? null,
      lastError: snapshot.lastError ?? null,
    }),
    buildAccountSnapshot: ({ account, runtime }: any) => ({
      accountId: account.accountId,
      enabled: account.enabled,
      configured: account.configured,
      running: runtime?.running ?? false,
    }),
  },
  gateway: {
    startAccount: async (ctx: any) => {
      ctx.log?.info?.(`hula: channel start requested (AI Node managed by plugin hook)`)
      ctx.setStatus?.({ accountId: ctx.accountId })

      return new Promise<void>((resolve) => {
        ctx.abortSignal?.addEventListener('abort', () => resolve(), { once: true })
      })
    },
  },
}

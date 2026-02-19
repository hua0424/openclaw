/**
 * HuLa channel plugin definition.
 * Registers as a channel in OpenClaw so messages can be routed through it.
 */
import type { ChannelPlugin, ChannelMeta } from 'openclaw/plugin-sdk'
import { DEFAULT_ACCOUNT_ID } from 'openclaw/plugin-sdk'

const meta: ChannelMeta = {
  id: 'hula',
  label: 'HuLa',
  selectionLabel: 'HuLa (via Relay Server)',
  docsPath: '/channels/hula',
  docsLabel: 'hula',
  blurb: 'HuLa IM client connected via Relay Server.',
  aliases: [],
  order: 80,
}

export const hulaPlugin: ChannelPlugin = {
  id: 'hula',
  meta,
  pairing: {
    idLabel: 'hulaClientId',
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
      '- HuLa targeting: omit `target` to reply to the current conversation.',
    ],
  },
  reload: { configPrefixes: ['channels.hula'] },
  configSchema: {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        enabled: { type: 'boolean' },
        relayUrl: { type: 'string' },
        gatewayName: { type: 'string' },
        relayToken: { type: 'string' },
        dmPolicy: { type: 'string', enum: ['open', 'pairing'] },
      },
    },
  },
  config: {
    listAccountIds: () => [DEFAULT_ACCOUNT_ID],
    resolveAccount: (cfg: any) => ({
      accountId: DEFAULT_ACCOUNT_ID,
      enabled: cfg.channels?.hula?.enabled ?? false,
      configured: !!cfg.channels?.hula?.relayUrl,
      config: cfg.channels?.hula ?? {},
    }),
    defaultAccountId: () => DEFAULT_ACCOUNT_ID,
    isConfigured: (account: any) => account.configured,
    describeAccount: (account: any) => ({
      accountId: account.accountId,
      enabled: account.enabled,
      configured: account.configured,
      relayUrl: account.config?.relayUrl,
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
      // The actual connection logic is handled by the plugin's gateway_start hook.
      // This is a placeholder — the RelayClient is started in index.ts.
      ctx.log?.info?.(`hula: channel start requested (relay managed by plugin hook)`)
      ctx.setStatus?.({ accountId: ctx.accountId })

      // Return a promise that resolves when abort signal fires
      return new Promise<void>((resolve) => {
        ctx.abortSignal?.addEventListener('abort', () => resolve(), { once: true })
      })
    },
  },
}

/** Messages from Relay Server to Adapter */
export interface RelayRegisteredMsg {
  type: 'registered'
  pairingCode: string
  codeExpiresAt: number
  existingClients: Array<{
    clientId: string
    name: string
    platform: string
    online: boolean
  }>
}

export interface RelayPairingCodeRefreshMsg {
  type: 'pairing_code_refresh'
  pairingCode: string
  codeExpiresAt: number
}

export interface RelayClientPairedMsg {
  type: 'client_paired'
  clientId: string
  clientName: string
  platform: string
}

export interface RelayClientMessageMsg {
  type: 'client_message'
  clientId: string
  payload: any
}

export interface RelayErrorMsg {
  type: 'error'
  error: string
  message: string
}

export type RelayInboundMsg =
  | RelayRegisteredMsg
  | RelayPairingCodeRefreshMsg
  | RelayClientPairedMsg
  | RelayClientMessageMsg
  | RelayErrorMsg

/** HuLa adapter config from OpenClaw config.yaml */
export interface HulaAdapterConfig {
  relayUrl?: string
  gatewayName?: string
  relayToken?: string
  dmPolicy?: 'open' | 'pairing'
}

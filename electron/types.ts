export type TunnelStatus = 'disconnected' | 'connecting' | 'connected';
export type ProtocolMode = 'wireguard' | 'stealth' | 'openvpn';
export type RoutingMode = 'rule' | 'global' | 'direct';
export type TakeoverMode = 'system-proxy' | 'tun';

export interface VpnNode {
  id: string;
  code: string;
  country: string;
  city: string;
  host: string;
  port: number;
  asn: string;
  ip: string;
  lon: number;
  lat: number;
  ping: number;
  load: number;
  tags: string[];
  fav: boolean;
  source: 'demo' | 'subscription' | 'wireguard';
  protocolType: 'wireguard' | 'vless' | 'trojan' | 'shadowsocks' | 'vmess' | 'hysteria2' | 'socks' | 'demo';
  outbound?: Record<string, unknown>;
}

export interface SubscriptionProfile {
  id: string;
  name: string;
  url: string;
  nodeCount: number;
  updatedAt: string;
}

export interface SplitAppRule {
  id: string;
  name: string;
  proc: string;
  executables: string[];
  mode: 'proxy' | 'bypass';
}

export interface SecurityToggle {
  id: 'killswitch' | 'netshield' | 'pqkem' | 'lan';
  title: string;
  desc: string;
  enabled: boolean;
}

export interface AutoPilotRule {
  id: 'wifi' | 'ai-route' | 'media-4k' | 'cn-direct';
  title: string;
  desc: string;
  enabled: boolean;
}

export interface ConnectRequest {
  node: VpnNode;
  entryNode?: VpnNode;
  multiHop: boolean;
  protocol?: ProtocolMode;
  routingMode?: RoutingMode;
  takeoverMode: TakeoverMode;
  security: SecurityToggle[];
  autopilot: AutoPilotRule[];
  splitApps: SplitAppRule[];
  /** Demo mode MUST be opted into explicitly; missing core on real nodes always errors. */
  explicitDemo?: boolean;
}

export interface VaultState {
  customNodes: VpnNode[];
  subscriptions: SubscriptionProfile[];
  activeNodeId: string | null;
  entryNodeId: string | null;
  multiHop: boolean;
  protocol: ProtocolMode;
  routingMode: RoutingMode;
  takeoverMode: TakeoverMode;
  security: SecurityToggle[];
  autopilot: AutoPilotRule[];
  splitApps: SplitAppRule[];
  encryptedAtRest: boolean;
  /** Present when OS encryption is unavailable so plaintext credentials are NOT written to disk. */
  storageWarning?: string;
}

export interface CoreCapabilities {
  hasSingBox: boolean;
  hasWintun: boolean;
  isAdmin: boolean;
  platform: string;
  binDir: string;
  engineMode: 'live' | 'demo';
}

export interface TelemetrySnapshot {
  status: TunnelStatus;
  handshakeStep: number;
  engineMode: 'live' | 'demo';
  downMBps: number;
  upMBps: number;
  totalGB: number;
  uptimeSeconds: number;
  blockedCount: number;
  netShieldRuleCount: number;
  activeIp: string;
  activePing: number;
  activeNodeId: string;
  mixedPort: number;
  socksPort: number;
  speedTesting: boolean;
  wifiSsid: string | null;
  wifiOpen: boolean;
  killSwitchTripped: boolean;
  error?: string;
}

export interface LeakAuditItem {
  id: string;
  title: string;
  detail: string;
  status: 'pass' | 'warn' | 'idle';
  badge: string;
  verified: boolean;
  checkType: 'live-probe' | 'config-only';
}

export interface ImportResult {
  ok: boolean;
  nodes: VpnNode[];
  message: string;
}

export interface UpdateState {
  status: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'up-to-date' | 'error';
  currentVersion: string;
  latestVersion: string | null;
  releaseUrl: string;
  progress: number;
  message: string;
}

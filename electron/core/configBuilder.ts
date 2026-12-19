import { ConnectRequest, RoutingMode, VpnNode } from '../types';

export const MIXED_PROXY_PORT = 7890;
export const SOCKS_PROXY_PORT = 7891;
export const CLASH_API_PORT = 19090;

export const NETSHIELD_BLOCKED_DOMAINS: string[] = [
  'doubleclick.net',
  'googlesyndication.com',
  'googleadservices.com',
  'adservice.google.com',
  'google-analytics.com',
  'analytics.tiktok.com',
  'ads.tiktok.com',
  'telemetry.microsoft.com',
  'vortex.data.microsoft.com',
  'criteo.com',
  'taboola.com',
  'outbrain.com',
  'scorecardresearch.com',
  'quantserve.com',
  'adnxs.com',
  'rubiconproject.com',
  'pubmatic.com',
  'openx.net',
  'advertising.com',
  'appsflyer.com',
  'adjust.com',
  'hm.baidu.com',
  'pos.baidu.com',
  'cpro.baidu.com',
  'tanx.com',
  'miaozhen.com'
];

export const AI_PROXY_DOMAINS: string[] = [
  'openai.com',
  'chatgpt.com',
  'oaistatic.com',
  'oaiusercontent.com',
  'anthropic.com',
  'claude.ai',
  'github.com',
  'githubusercontent.com',
  'googleapis.com',
  'gemini.google.com',
  'huggingface.co'
];

export const CN_DIRECT_DOMAINS: string[] = [
  'cn',
  'gov.cn',
  'edu.cn',
  'icbc.com.cn',
  'ccb.com',
  'cmbchina.com',
  'abchina.com',
  'boc.cn',
  'alipay.com',
  'tenpay.com',
  'weixin.qq.com',
  'qq.com',
  'wechat.com',
  '12306.cn',
  'taobao.com',
  'tmall.com',
  'jd.com',
  'pinduoduo.com',
  'baidu.com',
  'bilibili.com',
  'douyin.com',
  '163.com',
  '126.com',
  'weibo.com',
  'zhihu.com',
  'meituan.com',
  'dianping.com',
  'aliyun.com',
  'aliyuncs.com',
  'myqcloud.com',
  'feishu.cn',
  'dingtalk.com',
  'wps.cn'
];

/**
 * Normalizes legacy WireGuard outbound specs (e.g. from older saved vaults)
 * into sing-box 1.11–1.14 native `endpoints` format.
 */
function normalizeWireGuardEndpoint(spec: Record<string, unknown>, tag: string): Record<string, unknown> {
  if (Array.isArray(spec.peers)) {
    return { ...spec, type: 'wireguard', tag };
  }
  const localAddr = Array.isArray(spec.local_address)
    ? spec.local_address
    : [String(spec.local_address || '10.66.66.2/32')];

  const peer: Record<string, unknown> = {
    address: String(spec.server || ''),
    port: Number(spec.server_port || 51820),
    public_key: String(spec.peer_public_key || ''),
    allowed_ips: ['0.0.0.0/0', '::/0']
  };
  if (spec.pre_shared_key) {
    peer.pre_shared_key = String(spec.pre_shared_key);
  }

  return {
    type: 'wireguard',
    tag,
    address: localAddr,
    private_key: String(spec.private_key || ''),
    mtu: Number(spec.mtu || 1420),
    peers: [peer]
  };
}

function addNodeToConfig(
  node: VpnNode,
  tag: string,
  detourTag: string | undefined,
  endpoints: Array<Record<string, unknown>>,
  outbounds: Array<Record<string, unknown>>
): void {
  const raw = node.outbound
    ? { ...node.outbound }
    : {
        type: 'socks',
        server: node.host,
        server_port: node.port || 443
      };

  if (raw.type === 'wireguard') {
    const ep = normalizeWireGuardEndpoint(raw, tag);
    if (detourTag) ep.detour = detourTag;
    endpoints.push(ep);
  } else {
    const ob: Record<string, unknown> = { ...raw, tag };
    if (detourTag) ob.detour = detourTag;
    outbounds.push(ob);
  }
}

export interface RuntimePorts {
  mixedPort: number;
  socksPort: number;
  clashApiPort: number;
}

/**
 * Compiles UI tunnel state into a strictly valid sing-box 1.14+ JSON configuration:
 * - Supports 3 genuine routing modes: 'rule' (smart split), 'global' (all via proxy), 'direct' (all direct)
 * - Uses sing-box 1.14 Route Rule Actions (sniff, hijack-dns, reject)
 * - Typed HTTPS DoH DNS servers and top-level `endpoints` for WireGuard
 */
export function buildSingBoxConfig(
  req: ConnectRequest,
  ports: RuntimePorts = { mixedPort: MIXED_PROXY_PORT, socksPort: SOCKS_PROXY_PORT, clashApiPort: CLASH_API_PORT }
): Record<string, unknown> {
  const routingMode: RoutingMode = req.routingMode ?? 'rule';
  const killSwitch = req.security.find((s) => s.id === 'killswitch')?.enabled ?? true;
  const netShield = req.security.find((s) => s.id === 'netshield')?.enabled ?? true;
  const lanBypass = req.security.find((s) => s.id === 'lan')?.enabled ?? true;
  const cnDirect = (req.autopilot.find((r) => r.id === 'cn-direct')?.enabled ?? true) && routingMode === 'rule';
  const aiRoute = (req.autopilot.find((r) => r.id === 'ai-route')?.enabled ?? true) && routingMode === 'rule';

  const inbounds: Array<Record<string, unknown>> = [
    {
      type: 'mixed',
      tag: 'mixed-in',
      listen: '127.0.0.1',
      listen_port: ports.mixedPort
    },
    {
      type: 'socks',
      tag: 'socks-in',
      listen: '127.0.0.1',
      listen_port: ports.socksPort
    }
  ];

  if (req.takeoverMode === 'tun') {
    inbounds.unshift({
      type: 'tun',
      tag: 'tun-in',
      interface_name: 'Ethernet-Net0',
      address: ['172.24.88.1/30'],
      mtu: req.protocol === 'stealth' ? 1380 : 1420,
      auto_route: true,
      strict_route: killSwitch,
      stack: 'system'
    });
  }

  const endpoints: Array<Record<string, unknown>> = [];
  const outbounds: Array<Record<string, unknown>> = [];

  const useMultiHop =
    req.multiHop &&
    Boolean(req.entryNode) &&
    req.entryNode!.id !== req.node.id &&
    Boolean(req.entryNode!.outbound);

  if (useMultiHop && req.entryNode) {
    addNodeToConfig(req.node, 'proxy', 'entry-hop', endpoints, outbounds);
    addNodeToConfig(req.entryNode, 'entry-hop', undefined, endpoints, outbounds);
  } else {
    addNodeToConfig(req.node, 'proxy', undefined, endpoints, outbounds);
  }

  outbounds.push({ type: 'direct', tag: 'direct' });

  const routeRules: Array<Record<string, unknown>> = [
    { action: 'sniff' },
    { protocol: 'dns', action: 'hijack-dns' }
  ];

  if (lanBypass) {
    routeRules.push({ ip_is_private: true, outbound: 'direct' });
  }

  if (netShield) {
    routeRules.push({
      domain_suffix: NETSHIELD_BLOCKED_DOMAINS,
      action: 'reject'
    });
  }

  const bypassProcs = req.splitApps.filter((a) => a.mode === 'bypass').flatMap((a) => a.executables);
  const proxyProcs = req.splitApps.filter((a) => a.mode === 'proxy').flatMap((a) => a.executables);

  if (routingMode === 'rule') {
    if (aiRoute) {
      routeRules.push({
        domain_suffix: AI_PROXY_DOMAINS,
        outbound: 'proxy'
      });
    }
    if (cnDirect) {
      routeRules.push({
        domain_suffix: CN_DIRECT_DOMAINS,
        outbound: 'direct'
      });
    }
    if (bypassProcs.length > 0) {
      routeRules.push({ process_name: bypassProcs, outbound: 'direct' });
    }
    if (proxyProcs.length > 0) {
      routeRules.push({ process_name: proxyProcs, outbound: 'proxy' });
    }
  } else if (routingMode === 'global') {
    if (bypassProcs.length > 0) {
      routeRules.push({ process_name: bypassProcs, outbound: 'direct' });
    }
  } else if (routingMode === 'direct') {
    if (proxyProcs.length > 0) {
      routeRules.push({ process_name: proxyProcs, outbound: 'proxy' });
    }
  }

  const finalOutbound = routingMode === 'direct' ? 'direct' : 'proxy';
  const finalDns = routingMode === 'direct' ? 'dns-direct' : 'dns-remote';

  const config: Record<string, unknown> = {
    log: { level: 'warn', timestamp: true },
    dns: {
      servers: [
        {
          type: 'https',
          tag: 'dns-remote',
          server: '1.1.1.1',
          server_port: 443,
          path: '/dns-query',
          detour: 'proxy'
        },
        {
          type: 'https',
          tag: 'dns-direct',
          server: '223.5.5.5',
          server_port: 443,
          path: '/dns-query'
        }
      ],
      rules: cnDirect ? [{ domain_suffix: CN_DIRECT_DOMAINS, server: 'dns-direct' }] : [],
      final: finalDns,
      strategy: 'prefer_ipv4'
    },
    inbounds,
    outbounds,
    route: {
      rules: routeRules,
      final: finalOutbound,
      auto_detect_interface: req.takeoverMode === 'tun',
      default_domain_resolver: 'dns-direct'
    },
    experimental: {
      clash_api: {
        external_controller: `127.0.0.1:${ports.clashApiPort}`,
        secret: ''
      }
    }
  };

  if (endpoints.length > 0) {
    config.endpoints = endpoints;
  }

  return config;
}

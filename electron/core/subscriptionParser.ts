import yaml from 'js-yaml';
import { VpnNode } from '../types';
import { matchGeoFromLabel } from './geoMatcher';

function makeId(prefix: string, idx: number, name: string): string {
  const clean = name.replace(/[^a-zA-Z0-9]/g, '').slice(0, 10).toLowerCase() || 'node';
  return `${prefix}-${idx}-${clean}-${Date.now().toString(36).slice(-4)}`;
}

function decodeBase64Safe(b64: string): string {
  const normalized = b64.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(padLen), 'base64').toString('utf8');
}

function tryDecodeBase64(input: string): string {
  const trimmed = input.trim();
  if (trimmed.includes('://') || trimmed.includes('proxies:') || trimmed.includes('[Interface]')) {
    return trimmed;
  }
  try {
    const decoded = decodeBase64Safe(trimmed);
    if (decoded.includes('://') || decoded.includes('proxies:') || decoded.includes('[Interface]')) {
      return decoded;
    }
  } catch {
    // not base64
  }
  return trimmed;
}

/**
 * Builds a sing-box 1.11–1.14 compliant WireGuard endpoint specification.
 */
function buildWireGuardEndpointSpec(opts: {
  host: string;
  port: number;
  addresses: string[];
  privateKey: string;
  publicKey: string;
  preSharedKey?: string;
  reserved?: number[];
  mtu?: number;
}): Record<string, unknown> {
  const peer: Record<string, unknown> = {
    address: opts.host,
    port: opts.port,
    public_key: opts.publicKey,
    allowed_ips: ['0.0.0.0/0', '::/0']
  };
  if (opts.preSharedKey) {
    peer.pre_shared_key = opts.preSharedKey;
  }
  if (Array.isArray(opts.reserved) && opts.reserved.length === 3 && opts.reserved.every((n) => Number.isInteger(n))) {
    peer.reserved = opts.reserved;
  }

  return {
    type: 'wireguard',
    tag: 'proxy',
    address: opts.addresses,
    private_key: opts.privateKey,
    mtu: opts.mtu || 1420,
    peers: [peer]
  };
}

function buildSingBoxTransportFromClash(p: Record<string, unknown>): Record<string, unknown> | undefined {
  const net = String(p.network || '').toLowerCase();
  if (!net || net === 'tcp') return undefined;

  if (net === 'ws') {
    const wsOpts = (p['ws-opts'] as Record<string, unknown> | undefined) || {};
    const rawHeaders = (wsOpts.headers as Record<string, unknown> | undefined) || {};
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawHeaders)) {
      if (v !== undefined && v !== null && String(v).trim()) {
        headers[k] = String(v).trim();
      }
    }
    if (!headers.Host && typeof p['ws-headers'] === 'object' && p['ws-headers']) {
      const legacyH = p['ws-headers'] as Record<string, unknown>;
      if (legacyH.Host) headers.Host = String(legacyH.Host);
    }
    const transport: Record<string, unknown> = {
      type: 'ws',
      path: String(wsOpts.path || p['ws-path'] || '/')
    };
    if (Object.keys(headers).length > 0) {
      transport.headers = headers;
    }
    if (typeof wsOpts['max-early-data'] === 'number' && wsOpts['max-early-data'] > 0) {
      transport.max_early_data = wsOpts['max-early-data'];
    }
    if (typeof wsOpts['early-data-header-name'] === 'string' && wsOpts['early-data-header-name']) {
      transport.early_data_header_name = wsOpts['early-data-header-name'];
    }
    return transport;
  }

  if (net === 'grpc') {
    const grpcOpts = (p['grpc-opts'] as Record<string, unknown> | undefined) || {};
    return {
      type: 'grpc',
      service_name: String(grpcOpts['grpc-service-name'] || grpcOpts.serviceName || '')
    };
  }

  if (net === 'h2' || net === 'http') {
    const h2Opts =
      (p['h2-opts'] as Record<string, unknown> | undefined) ||
      (p['http-opts'] as Record<string, unknown> | undefined) ||
      {};
    const rawHost = h2Opts.host;
    const hosts = Array.isArray(rawHost)
      ? rawHost.map((h) => String(h)).filter(Boolean)
      : typeof rawHost === 'string' && rawHost
      ? [rawHost]
      : undefined;
    const rawPath = h2Opts.path;
    const pathVal = Array.isArray(rawPath) ? String(rawPath[0] || '/') : String(rawPath || '/');
    return {
      type: 'http',
      ...(hosts && hosts.length > 0 ? { host: hosts } : {}),
      path: pathVal
    };
  }

  if (net === 'httpupgrade') {
    const wsOpts = (p['ws-opts'] as Record<string, unknown> | undefined) || {};
    const rawHeaders = (wsOpts.headers as Record<string, unknown> | undefined) || {};
    const hostHeader = rawHeaders.Host || rawHeaders.host;
    return {
      type: 'httpupgrade',
      path: String(wsOpts.path || '/'),
      ...(hostHeader ? { host: String(hostHeader) } : {})
    };
  }

  return undefined;
}

function buildSingBoxTlsFromClash(
  p: Record<string, unknown>,
  host: string,
  forceTls = false
): Record<string, unknown> | undefined {
  const realityOpts = p['reality-opts'] as Record<string, unknown> | undefined;
  const hasReality = Boolean(realityOpts && realityOpts['public-key']);
  const tlsEnabled = forceTls || hasReality || Boolean(p.tls);
  if (!tlsEnabled) return undefined;

  const sni = String(p.servername || p.sni || host);
  const insecure = Boolean(p['skip-cert-verify']);
  const fp = String(p['client-fingerprint'] || p.fingerprint || (hasReality ? 'chrome' : '')).trim();
  const rawAlpn = p.alpn;
  const alpn = Array.isArray(rawAlpn)
    ? rawAlpn.map((a) => String(a)).filter(Boolean)
    : typeof rawAlpn === 'string' && rawAlpn
    ? rawAlpn.split(',').map((s) => s.trim()).filter(Boolean)
    : undefined;

  const tlsObj: Record<string, unknown> = {
    enabled: true,
    server_name: sni,
    ...(insecure ? { insecure: true } : {}),
    ...(alpn && alpn.length > 0 ? { alpn } : {})
  };

  if (fp) {
    tlsObj.utls = { enabled: true, fingerprint: fp };
  }

  if (hasReality && realityOpts) {
    tlsObj.reality = {
      enabled: true,
      public_key: String(realityOpts['public-key']),
      short_id: String(realityOpts['short-id'] ?? '')
    };
  }

  return tlsObj;
}

function buildSingBoxTransportFromUrl(url: URL): Record<string, unknown> | undefined {
  const type = (url.searchParams.get('type') || 'tcp').toLowerCase();
  if (type === 'ws') {
    const wsHost = url.searchParams.get('host');
    return {
      type: 'ws',
      path: url.searchParams.get('path') || '/',
      ...(wsHost ? { headers: { Host: wsHost } } : {})
    };
  }
  if (type === 'grpc') {
    return {
      type: 'grpc',
      service_name: url.searchParams.get('serviceName') || url.searchParams.get('path') || ''
    };
  }
  if (type === 'http' || type === 'h2') {
    const hHost = url.searchParams.get('host');
    return {
      type: 'http',
      ...(hHost ? { host: hHost.split(',').map((s) => s.trim()).filter(Boolean) } : {}),
      path: url.searchParams.get('path') || '/'
    };
  }
  if (type === 'httpupgrade') {
    const huHost = url.searchParams.get('host');
    return {
      type: 'httpupgrade',
      path: url.searchParams.get('path') || '/',
      ...(huHost ? { host: huHost } : {})
    };
  }
  return undefined;
}

export function parseWireGuardConf(raw: string, customName?: string): VpnNode[] {
  const lines = raw.split(/\r?\n/);
  let section = '';
  const iface: Record<string, string> = {};
  const peer: Record<string, string> = {};

  for (const line of lines) {
    const clean = line.replace(/#.*$/, '').trim();
    if (!clean) continue;
    if (clean.startsWith('[') && clean.endsWith(']')) {
      section = clean.slice(1, -1).toLowerCase();
      continue;
    }
    const eq = clean.indexOf('=');
    if (eq === -1) continue;
    const key = clean.slice(0, eq).trim().toLowerCase();
    const val = clean.slice(eq + 1).trim();
    if (section === 'interface') iface[key] = val;
    else if (section === 'peer') peer[key] = val;
  }

  if (!iface.privatekey || !peer.publickey || !peer.endpoint) {
    return [];
  }

  const endpoint = peer.endpoint;
  const lastColon = endpoint.lastIndexOf(':');
  const host = lastColon > 0 ? endpoint.slice(0, lastColon).replace(/^\[|\]$/g, '') : endpoint;
  const port = lastColon > 0 ? Number(endpoint.slice(lastColon + 1)) || 51820 : 51820;
  const label = customName || `WireGuard · ${host}`;
  const geo = matchGeoFromLabel(label);
  const localAddresses = (iface.address || '10.66.66.2/32')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const outbound = buildWireGuardEndpointSpec({
    host,
    port,
    addresses: localAddresses,
    privateKey: iface.privatekey,
    publicKey: peer.publickey,
    preSharedKey: peer.presharedkey,
    mtu: Number(iface.mtu) || 1420
  });

  return [
    {
      id: makeId('wg', 0, label),
      code: geo.code,
      country: geo.country,
      city: label,
      host,
      port,
      asn: 'WireGuard Endpoint',
      ip: host,
      lon: geo.lon,
      lat: geo.lat,
      ping: 0,
      load: 18,
      tags: Array.from(new Set([...geo.tags, 'privacy'])),
      fav: true,
      source: 'wireguard',
      protocolType: 'wireguard',
      outbound
    }
  ];
}

function parseShadowsocksUri(trimmed: string, idx: number): VpnNode | null {
  try {
    let body = trimmed.slice(5); // strip "ss://"
    let hashName = '';
    const hashIdx = body.indexOf('#');
    if (hashIdx >= 0) {
      hashName = decodeURIComponent(body.slice(hashIdx + 1));
      body = body.slice(0, hashIdx);
    }

    let queryStr = '';
    const qIdx = body.indexOf('?');
    if (qIdx >= 0) {
      queryStr = body.slice(qIdx + 1);
      body = body.slice(0, qIdx);
    }

    // Legacy full-Base64 format: ss://BASE64(method:password@host:port)#tag
    if (!body.includes('@')) {
      body = decodeBase64Safe(body).trim();
    }

    const atIdx = body.lastIndexOf('@');
    if (atIdx <= 0) return null;

    let userInfo = decodeURIComponent(body.slice(0, atIdx));
    const hostPort = body.slice(atIdx + 1);
    if (!userInfo.includes(':')) {
      userInfo = decodeBase64Safe(userInfo);
    }
    const colonCred = userInfo.indexOf(':');
    if (colonCred <= 0) return null;

    const method = userInfo.slice(0, colonCred).trim();
    const password = userInfo.slice(colonCred + 1);

    const parsedHostUrl = new URL(`http://${hostPort}`);
    const host = parsedHostUrl.hostname.replace(/^\[|\]$/g, '');
    const port = Number(parsedHostUrl.port) || 443;
    if (!host) return null;

    const name = hashName || `SS · ${host}`;
    const geo = matchGeoFromLabel(`${name} ${host}`);

    const outbound: Record<string, unknown> = {
      type: 'shadowsocks',
      tag: 'proxy',
      server: host,
      server_port: port,
      method: method || 'aes-256-gcm',
      password
    };

    if (queryStr) {
      const params = new URLSearchParams(queryStr);
      const rawPlugin = params.get('plugin');
      if (rawPlugin) {
        const semi = rawPlugin.indexOf(';');
        const pluginName = (semi >= 0 ? rawPlugin.slice(0, semi) : rawPlugin).trim();
        const pluginOpts = semi >= 0 ? rawPlugin.slice(semi + 1).trim() : '';
        const mappedPlugin = pluginName === 'simple-obfs' || pluginName === 'obfs' ? 'obfs-local' : pluginName;
        if (mappedPlugin === 'obfs-local' || mappedPlugin === 'v2ray-plugin') {
          outbound.plugin = mappedPlugin;
          if (pluginOpts) outbound.plugin_opts = pluginOpts;
        }
      }
    }

    return {
      id: makeId('sub', idx, name),
      code: geo.code,
      country: geo.country,
      city: name,
      host,
      port,
      asn: `SS (${method})`,
      ip: host,
      lon: geo.lon,
      lat: geo.lat,
      ping: 0,
      load: 24 + (idx % 5) * 8,
      tags: geo.tags,
      fav: false,
      source: 'subscription',
      protocolType: 'shadowsocks',
      outbound
    };
  } catch {
    return null;
  }
}

function parseSingleUri(uri: string, idx: number): VpnNode | null {
  try {
    const trimmed = uri.trim();
    if (trimmed.toLowerCase().startsWith('ss://')) {
      return parseShadowsocksUri(trimmed, idx);
    }

    if (trimmed.toLowerCase().startsWith('vmess://')) {
      const b64 = trimmed.slice(8);
      const cfg = JSON.parse(decodeBase64Safe(b64)) as Record<string, string | number | boolean>;
      const name = String(cfg.ps || cfg.add || `VMess #${idx + 1}`);
      const host = String(cfg.add || '').trim();
      const port = Number(cfg.port) || 443;
      if (!host) return null;
      const geo = matchGeoFromLabel(`${name} ${host}`);
      const outbound: Record<string, unknown> = {
        type: 'vmess',
        tag: 'proxy',
        server: host,
        server_port: port,
        uuid: String(cfg.id || ''),
        alter_id: Number(cfg.aid || 0),
        security: String(cfg.scy || 'auto')
      };

      const isTls = cfg.tls === 'tls' || cfg.tls === true;
      if (isTls) {
        const tlsObj: Record<string, unknown> = {
          enabled: true,
          server_name: String(cfg.sni || cfg.host || host)
        };
        if (cfg.allowInsecure === true || cfg.allowInsecure === 1 || cfg.allowInsecure === '1') {
          tlsObj.insecure = true;
        }
        if (cfg.fp) {
          tlsObj.utls = { enabled: true, fingerprint: String(cfg.fp) };
        }
        if (cfg.alpn) {
          tlsObj.alpn = String(cfg.alpn).split(',').map((s) => s.trim()).filter(Boolean);
        }
        outbound.tls = tlsObj;
      }

      const net = String(cfg.net || 'tcp').toLowerCase();
      if (net === 'ws') {
        outbound.transport = {
          type: 'ws',
          path: String(cfg.path || '/'),
          ...(cfg.host ? { headers: { Host: String(cfg.host) } } : {})
        };
      } else if (net === 'grpc') {
        outbound.transport = {
          type: 'grpc',
          service_name: String(cfg.path || cfg.serviceName || '')
        };
      } else if (net === 'h2' || net === 'http') {
        outbound.transport = {
          type: 'http',
          ...(cfg.host ? { host: String(cfg.host).split(',').map((s) => s.trim()).filter(Boolean) } : {}),
          path: String(cfg.path || '/')
        };
      } else if (net === 'httpupgrade') {
        outbound.transport = {
          type: 'httpupgrade',
          path: String(cfg.path || '/'),
          ...(cfg.host ? { host: String(cfg.host) } : {})
        };
      }

      return {
        id: makeId('sub', idx, name),
        code: geo.code,
        country: geo.country,
        city: name,
        host,
        port,
        asn: 'VMess Node',
        ip: host,
        lon: geo.lon,
        lat: geo.lat,
        ping: 0,
        load: 25 + (idx % 4) * 9,
        tags: geo.tags,
        fav: false,
        source: 'subscription',
        protocolType: 'vmess',
        outbound
      };
    }

    const url = new URL(trimmed);
    const scheme = url.protocol.replace(':', '').toLowerCase();
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const port = Number(url.port) || 443;
    const name = decodeURIComponent(url.hash.replace(/^#/, '')) || `${scheme.toUpperCase()} · ${host}`;
    const geo = matchGeoFromLabel(`${name} ${host}`);

    if (scheme === 'vless') {
      const sni = url.searchParams.get('sni') || url.searchParams.get('peer') || host;
      const security = (url.searchParams.get('security') || 'tls').toLowerCase();
      const pbk = url.searchParams.get('pbk');
      const sid = url.searchParams.get('sid') || '';
      const fp = url.searchParams.get('fp') || (security === 'reality' ? 'chrome' : '');
      const flow = url.searchParams.get('flow') || undefined;
      const insecure =
        url.searchParams.get('allowInsecure') === '1' ||
        url.searchParams.get('insecure') === '1' ||
        url.searchParams.get('insecure') === 'true';
      const alpnParam = url.searchParams.get('alpn');
      const packetEncoding = url.searchParams.get('packetEncoding') || undefined;
      const transport = buildSingBoxTransportFromUrl(url);

      const outbound: Record<string, unknown> = {
        type: 'vless',
        tag: 'proxy',
        server: host,
        server_port: port,
        uuid: decodeURIComponent(url.username),
        ...(flow && !transport ? { flow } : {}),
        ...(packetEncoding ? { packet_encoding: packetEncoding } : {})
      };

      if (security === 'tls' || security === 'reality') {
        const tlsObj: Record<string, unknown> = {
          enabled: true,
          server_name: sni,
          ...(insecure ? { insecure: true } : {}),
          ...(alpnParam ? { alpn: alpnParam.split(',').map((s) => s.trim()).filter(Boolean) } : {})
        };
        if (fp) {
          tlsObj.utls = { enabled: true, fingerprint: fp };
        }
        if (security === 'reality' && pbk) {
          if (!tlsObj.utls) {
            tlsObj.utls = { enabled: true, fingerprint: 'chrome' };
          }
          tlsObj.reality = { enabled: true, public_key: pbk, short_id: sid };
        }
        outbound.tls = tlsObj;
      }

      if (transport) {
        outbound.transport = transport;
      }

      return {
        id: makeId('sub', idx, name),
        code: geo.code,
        country: geo.country,
        city: name,
        host,
        port,
        asn: security === 'reality' ? 'VLESS Reality' : 'VLESS TLS',
        ip: host,
        lon: geo.lon,
        lat: geo.lat,
        ping: 0,
        load: 22 + (idx % 5) * 8,
        tags: geo.tags,
        fav: false,
        source: 'subscription',
        protocolType: 'vless',
        outbound
      };
    }

    if (scheme === 'trojan') {
      const sni = url.searchParams.get('sni') || url.searchParams.get('peer') || host;
      const security = (url.searchParams.get('security') || 'tls').toLowerCase();
      const pbk = url.searchParams.get('pbk');
      const sid = url.searchParams.get('sid') || '';
      const fp = url.searchParams.get('fp') || (security === 'reality' ? 'chrome' : '');
      const insecure =
        url.searchParams.get('allowInsecure') === '1' ||
        url.searchParams.get('insecure') === '1' ||
        url.searchParams.get('insecure') === 'true';
      const alpnParam = url.searchParams.get('alpn');
      const transport = buildSingBoxTransportFromUrl(url);

      const tlsObj: Record<string, unknown> = {
        enabled: true,
        server_name: sni,
        ...(insecure ? { insecure: true } : {}),
        ...(alpnParam ? { alpn: alpnParam.split(',').map((s) => s.trim()).filter(Boolean) } : {})
      };
      if (fp) {
        tlsObj.utls = { enabled: true, fingerprint: fp };
      }
      if (security === 'reality' && pbk) {
        tlsObj.reality = { enabled: true, public_key: pbk, short_id: sid };
      }

      const outbound: Record<string, unknown> = {
        type: 'trojan',
        tag: 'proxy',
        server: host,
        server_port: port,
        password: decodeURIComponent(url.username),
        tls: tlsObj,
        ...(transport ? { transport } : {})
      };
      return {
        id: makeId('sub', idx, name),
        code: geo.code,
        country: geo.country,
        city: name,
        host,
        port,
        asn: 'Trojan TLS',
        ip: host,
        lon: geo.lon,
        lat: geo.lat,
        ping: 0,
        load: 26 + (idx % 4) * 7,
        tags: geo.tags,
        fav: false,
        source: 'subscription',
        protocolType: 'trojan',
        outbound
      };
    }

    if (scheme === 'hysteria2' || scheme === 'hy2') {
      const sni = url.searchParams.get('sni') || host;
      const insecure = url.searchParams.get('insecure') === '1' || url.searchParams.get('insecure') === 'true';
      const obfsType = url.searchParams.get('obfs');
      const obfsPassword = url.searchParams.get('obfs-password') || url.searchParams.get('obfs_password');
      const alpnParam = url.searchParams.get('alpn');
      const outbound: Record<string, unknown> = {
        type: 'hysteria2',
        tag: 'proxy',
        server: host,
        server_port: port,
        password: decodeURIComponent(url.username),
        tls: {
          enabled: true,
          server_name: sni,
          insecure,
          ...(alpnParam ? { alpn: alpnParam.split(',').map((s) => s.trim()).filter(Boolean) } : {})
        }
      };
      if (obfsType && obfsPassword) {
        outbound.obfs = { type: obfsType, password: decodeURIComponent(obfsPassword) };
      }
      return {
        id: makeId('sub', idx, name),
        code: geo.code,
        country: geo.country,
        city: name,
        host,
        port,
        asn: obfsType ? `Hysteria2 (${obfsType})` : 'Hysteria2 QUIC',
        ip: host,
        lon: geo.lon,
        lat: geo.lat,
        ping: 0,
        load: 19 + (idx % 4) * 8,
        tags: geo.tags,
        fav: false,
        source: 'subscription',
        protocolType: 'hysteria2',
        outbound
      };
    }

    if (scheme === 'wireguard' || scheme === 'wg') {
      const privateKey = decodeURIComponent(url.username || url.searchParams.get('privateKey') || '');
      const publicKey = url.searchParams.get('publickey') || url.searchParams.get('publicKey') || '';
      if (!privateKey || !publicKey) return null;
      const addrRaw = url.searchParams.get('address') || '10.66.66.2/32';
      const addresses = addrRaw.split(',').map((s) => s.trim()).filter(Boolean);
      const reservedRaw = url.searchParams.get('reserved');
      const reserved = reservedRaw
        ? reservedRaw.split(',').map((n) => Number(n.trim())).filter((n) => Number.isInteger(n))
        : undefined;
      const wgPort = Number(url.port) || 51820;
      const outbound = buildWireGuardEndpointSpec({
        host,
        port: wgPort,
        addresses,
        privateKey,
        publicKey,
        preSharedKey: url.searchParams.get('presharedkey') || url.searchParams.get('preSharedKey') || undefined,
        reserved,
        mtu: Number(url.searchParams.get('mtu')) || 1420
      });
      return {
        id: makeId('wg', idx, name),
        code: geo.code,
        country: geo.country,
        city: name,
        host,
        port: wgPort,
        asn: 'WireGuard Endpoint',
        ip: host,
        lon: geo.lon,
        lat: geo.lat,
        ping: 42,
        load: 18,
        tags: Array.from(new Set([...geo.tags, 'privacy'])),
        fav: false,
        source: 'wireguard',
        protocolType: 'wireguard',
        outbound
      };
    }

    if (scheme === 'socks5' || scheme === 'socks') {
      const sockPort = Number(url.port) || 1080;
      const outbound: Record<string, unknown> = {
        type: 'socks',
        tag: 'proxy',
        server: host,
        server_port: sockPort,
        version: '5'
      };
      if (url.username) outbound.username = decodeURIComponent(url.username);
      if (url.password) outbound.password = decodeURIComponent(url.password);
      return {
        id: makeId('sub', idx, name),
        code: geo.code,
        country: geo.country,
        city: name,
        host,
        port: sockPort,
        asn: 'SOCKS5 Proxy',
        ip: host,
        lon: geo.lon,
        lat: geo.lat,
        ping: 0,
        load: 20,
        tags: geo.tags,
        fav: false,
        source: 'subscription',
        protocolType: 'socks',
        outbound
      };
    }
  } catch {
    return null;
  }
  return null;
}

function parseClashShadowsocksPlugin(p: Record<string, unknown>): { plugin?: string; plugin_opts?: string } {
  const rawPlugin = String(p.plugin || '').toLowerCase();
  const opts = (p['plugin-opts'] as Record<string, unknown> | undefined) || {};
  if (!rawPlugin) return {};

  if (rawPlugin === 'obfs' || rawPlugin === 'obfs-local' || rawPlugin === 'simple-obfs') {
    const mode = String(opts.mode || 'tls');
    const host = opts.host ? `;obfs-host=${String(opts.host)}` : '';
    return { plugin: 'obfs-local', plugin_opts: `obfs=${mode}${host}` };
  }
  if (rawPlugin === 'v2ray-plugin') {
    const parts: string[] = [];
    if (String(opts.mode || 'websocket') === 'websocket') {
      if (opts.tls) parts.push('tls');
      if (opts.host) parts.push(`host=${String(opts.host)}`);
      if (opts.path) parts.push(`path=${String(opts.path)}`);
      if (opts.mux) parts.push('mux=4');
    }
    return { plugin: 'v2ray-plugin', ...(parts.length > 0 ? { plugin_opts: parts.join(';') } : {}) };
  }
  return {};
}

function parseMbps(val: unknown): number | undefined {
  if (typeof val === 'number' && val > 0) return Math.round(val);
  if (typeof val === 'string') {
    const m = val.match(/(\d+(?:\.\d+)?)/);
    if (m) {
      const n = Math.round(Number(m[1]));
      if (n > 0) return n;
    }
  }
  return undefined;
}

function parseClashYaml(raw: string): VpnNode[] {
  const doc = yaml.load(raw) as { proxies?: Array<Record<string, unknown>> } | null;
  if (!doc || !Array.isArray(doc.proxies)) return [];

  const nodes: VpnNode[] = [];
  doc.proxies.forEach((p, idx) => {
    const name = String(p.name || `Node #${idx + 1}`);
    const host = String(p.server || '').trim().replace(/^\[|\]$/g, '');
    const port = Number(p.port) || 443;
    const type = String(p.type || '').toLowerCase();
    if (!host) return;

    const geo = matchGeoFromLabel(`${name} ${host}`);
    let outbound: Record<string, unknown> | undefined;
    let protocolType: VpnNode['protocolType'] = 'shadowsocks';
    let asnLabel = `Clash · ${type.toUpperCase()}`;

    if (type === 'ss' || type === 'shadowsocks') {
      protocolType = 'shadowsocks';
      const pluginSpec = parseClashShadowsocksPlugin(p);
      outbound = {
        type: 'shadowsocks',
        tag: 'proxy',
        server: host,
        server_port: port,
        method: String(p.cipher || 'aes-256-gcm'),
        password: String(p.password || ''),
        ...pluginSpec
      };
    } else if (type === 'trojan') {
      protocolType = 'trojan';
      const tls = buildSingBoxTlsFromClash(p, host, true);
      const transport = buildSingBoxTransportFromClash(p);
      outbound = {
        type: 'trojan',
        tag: 'proxy',
        server: host,
        server_port: port,
        password: String(p.password || ''),
        ...(tls ? { tls } : {}),
        ...(transport ? { transport } : {})
      };
    } else if (type === 'vless') {
      protocolType = 'vless';
      const tls = buildSingBoxTlsFromClash(p, host, false);
      const transport = buildSingBoxTransportFromClash(p);
      const flow = typeof p.flow === 'string' && p.flow.trim() ? p.flow.trim() : undefined;
      const packetEncoding =
        typeof p['packet-encoding'] === 'string' && p['packet-encoding'].trim()
          ? p['packet-encoding'].trim()
          : undefined;
      if (p['reality-opts']) {
        asnLabel = 'Clash · VLESS Reality';
      }
      outbound = {
        type: 'vless',
        tag: 'proxy',
        server: host,
        server_port: port,
        uuid: String(p.uuid || ''),
        ...(flow && !transport ? { flow } : {}),
        ...(packetEncoding ? { packet_encoding: packetEncoding } : {}),
        ...(tls ? { tls } : {}),
        ...(transport ? { transport } : {})
      };
    } else if (type === 'vmess') {
      protocolType = 'vmess';
      const tls = buildSingBoxTlsFromClash(p, host, false);
      const transport = buildSingBoxTransportFromClash(p);
      outbound = {
        type: 'vmess',
        tag: 'proxy',
        server: host,
        server_port: port,
        uuid: String(p.uuid || ''),
        alter_id: Number(p.alterId ?? p['alter-id'] ?? 0),
        security: String(p.cipher || 'auto'),
        ...(tls ? { tls } : {}),
        ...(transport ? { transport } : {})
      };
    } else if (type === 'hysteria2' || type === 'hy2') {
      protocolType = 'hysteria2';
      const tls = buildSingBoxTlsFromClash(p, host, true);
      const upMbps = parseMbps(p.up);
      const downMbps = parseMbps(p.down);
      outbound = {
        type: 'hysteria2',
        tag: 'proxy',
        server: host,
        server_port: port,
        password: String(p.password || p.auth || ''),
        ...(upMbps ? { up_mbps: upMbps } : {}),
        ...(downMbps ? { down_mbps: downMbps } : {}),
        ...(tls ? { tls } : {})
      };
      if (p.obfs && p['obfs-password']) {
        outbound.obfs = { type: String(p.obfs), password: String(p['obfs-password']) };
      }
    } else if (type === 'wireguard') {
      protocolType = 'wireguard';
      const addresses: string[] = [];
      if (p.ip) {
        const ipv4 = String(p.ip);
        addresses.push(ipv4.includes('/') ? ipv4 : `${ipv4}/32`);
      }
      if (p.ipv6) {
        const ipv6 = String(p.ipv6);
        addresses.push(ipv6.includes('/') ? ipv6 : `${ipv6}/128`);
      }
      if (addresses.length === 0) addresses.push('10.66.66.2/32');

      const reserved = Array.isArray(p.reserved)
        ? p.reserved.map((n) => Number(n)).filter((n) => Number.isInteger(n))
        : undefined;

      outbound = buildWireGuardEndpointSpec({
        host,
        port,
        addresses,
        privateKey: String(p['private-key'] || ''),
        publicKey: String(p['public-key'] || ''),
        preSharedKey: p['pre-shared-key'] ? String(p['pre-shared-key']) : undefined,
        reserved,
        mtu: Number(p.mtu || 1420)
      });
    } else if (type === 'socks5') {
      protocolType = 'socks';
      outbound = {
        type: 'socks',
        tag: 'proxy',
        server: host,
        server_port: port,
        version: '5',
        ...(p.username ? { username: String(p.username) } : {}),
        ...(p.password ? { password: String(p.password) } : {})
      };
    }

    if (outbound) {
      nodes.push({
        id: makeId('clash', idx, name),
        code: geo.code,
        country: geo.country,
        city: name,
        host,
        port,
        asn: asnLabel,
        ip: host,
        lon: geo.lon,
        lat: geo.lat,
        ping: 0,
        load: 20 + (idx % 5) * 9,
        tags: geo.tags,
        fav: false,
        source: type === 'wireguard' ? 'wireguard' : 'subscription',
        protocolType,
        outbound
      });
    }
  });

  return nodes;
}

function parseCustomNodeJson(raw: string, label?: string): VpnNode[] {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object' || typeof obj.server !== 'string') return [];

    const host = obj.server.trim();
    const baseRemark = label || String(obj.remark || host);
    const geo = matchGeoFromLabel(`${baseRemark} ${host}`);
    const results: VpnNode[] = [];

    // VLESS Reality multi-port block
    if (typeof obj.uuid === 'string' && Array.isArray(obj.ports)) {
      const sni = String(obj.sni || 'www.apple.com');
      const fp = String(obj.fingerprint || 'chrome');
      const pbk = typeof obj.publicKey === 'string' ? obj.publicKey : '';
      const sid = typeof obj.shortId === 'string' ? obj.shortId : '';
      const flow = typeof obj.flow === 'string' ? obj.flow : undefined;

      obj.ports.forEach((pVal, idx) => {
        const port = Number(pVal);
        if (!port) return;
        const name = `${baseRemark} · VLESS-${port}`;
        const tlsObj: Record<string, unknown> = {
          enabled: true,
          server_name: sni,
          utls: { enabled: true, fingerprint: fp }
        };
        if (pbk) {
          tlsObj.reality = { enabled: true, public_key: pbk, short_id: sid };
        }
        const outbound: Record<string, unknown> = {
          type: 'vless',
          tag: 'proxy',
          server: host,
          server_port: port,
          uuid: obj.uuid,
          ...(flow ? { flow } : {}),
          ...(obj.tfo ? { tcp_fast_open: true } : {}),
          tls: tlsObj
        };
        results.push({
          id: makeId('json', idx, name),
          code: geo.code,
          country: geo.country,
          city: name,
          host,
          port,
          asn: pbk ? 'VLESS Reality' : 'VLESS TLS',
          ip: host,
          lon: geo.lon,
          lat: geo.lat,
          ping: 0,
          load: 20,
          tags: Array.from(new Set([...geo.tags, 'streaming'])),
          fav: idx === 0,
          source: 'subscription',
          protocolType: 'vless',
          outbound
        });
      });
    }

    // Optional nested Hysteria2 block (supports single `port` or `ports` array + Brutal `up_mbps`/`down_mbps`)
    if (obj.hysteria2 && typeof obj.hysteria2 === 'object') {
      const hy = obj.hysteria2 as Record<string, unknown>;
      const hyPorts = Array.isArray(hy.ports)
        ? hy.ports.map((p) => Number(p)).filter(Boolean)
        : Number(hy.port)
        ? [Number(hy.port)]
        : [];
      if (hyPorts.length > 0 && typeof hy.password === 'string') {
        hyPorts.forEach((port) => {
          const name = `${baseRemark} · Hysteria2-${port}`;
          const outbound: Record<string, unknown> = {
            type: 'hysteria2',
            tag: 'proxy',
            server: host,
            server_port: port,
            password: hy.password,
            ...(typeof hy.up_mbps === 'number' && hy.up_mbps > 0 ? { up_mbps: hy.up_mbps } : {}),
            ...(typeof hy.down_mbps === 'number' && hy.down_mbps > 0 ? { down_mbps: hy.down_mbps } : {}),
            tls: {
              enabled: true,
              server_name: String(hy.sni || 'www.bing.com'),
              alpn: ['h3'],
              insecure: Boolean(hy.insecure)
            }
          };
          if (typeof hy.obfs === 'string' && typeof hy.obfs_password === 'string') {
            outbound.obfs = { type: hy.obfs, password: hy.obfs_password };
          }
          results.push({
            id: makeId('json-hy2', results.length, name),
            code: geo.code,
            country: geo.country,
            city: name,
            host,
            port,
            asn: hy.obfs ? `Hysteria2 Brutal (${String(hy.obfs)})` : 'Hysteria2 QUIC',
            ip: host,
            lon: geo.lon,
            lat: geo.lat,
            ping: 0,
            load: 18,
            tags: Array.from(new Set([...geo.tags, 'streaming'])),
            fav: true,
            source: 'subscription',
            protocolType: 'hysteria2',
            outbound
          });
        });
      }
    }

    return results;
  } catch {
    return [];
  }
}

export function parseSubscriptionContent(rawText: string, label?: string): VpnNode[] {
  const decoded = tryDecodeBase64(rawText);

  if (decoded.trimStart().startsWith('{')) {
    const jsonNodes = parseCustomNodeJson(decoded, label);
    if (jsonNodes.length > 0) return jsonNodes;
  }

  if (decoded.includes('[Interface]') && decoded.includes('[Peer]')) {
    return parseWireGuardConf(decoded, label);
  }

  if (decoded.includes('proxies:')) {
    const clashNodes = parseClashYaml(decoded);
    if (clashNodes.length > 0) return clashNodes;
  }

  const lines = decoded.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const nodes: VpnNode[] = [];
  lines.forEach((line, idx) => {
    if (/^(vless|vmess|trojan|ss|hysteria2|hy2|wireguard|wg|socks5|socks):\/\//i.test(line)) {
      const parsed = parseSingleUri(line, idx);
      if (parsed) nodes.push(parsed);
    }
  });
  return nodes;
}

export async function fetchSubscriptionFromUrl(url: string): Promise<VpnNode[]> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(url.trim(), {
      headers: { 'User-Agent': 'clash-verge/v2.0.0 mihomo/1.19 VEIL-VPN/1.3' },
      signal: controller.signal
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText}`);
    }
    const text = await res.text();
    return parseSubscriptionContent(text);
  } finally {
    clearTimeout(timeout);
  }
}

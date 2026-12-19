import fs from 'node:fs';
import path from 'node:path';
import { AutoPilotRule, ProtectedAppItem, SecurityToggle, SplitAppRule, VaultState } from '../types';
import { restrictFilePermissions } from './secretRedactor';

export interface VaultCryptoProvider {
  isEncryptionAvailable: () => boolean;
  encryptString: (plainText: string) => Buffer;
  decryptString: (encrypted: Buffer) => string;
}

export const DEFAULT_VAULT_AUTOPILOT: AutoPilotRule[] = [
  { id: 'wifi', title: '陌生公共 Wi-Fi 自动接管', desc: '检测到未加密开放热点时自动拉起加密隧道', enabled: true },
  { id: 'ai-route', title: 'AI 与研发域名智能选线', desc: '智能分流下访问 OpenAI / Anthropic / GitHub 强制走加密出口', enabled: true },
  { id: 'media-4k', title: '低延迟节点自动优选', desc: '一键连接未指定节点或唤醒恢复时优先选择实测最低延迟节点', enabled: false },
  { id: 'cn-direct', title: '国内域名与政务网银直连', desc: '智能分流下 .cn、国内银行、微信支付宝及主流国内站点自动直连', enabled: true }
];

export const DEFAULT_VAULT_SECURITY: SecurityToggle[] = [
  {
    id: 'killswitch',
    title: '有限断线保护 (Kill Switch)',
    desc: '系统代理模式在内核崩溃后锁定失效代理（覆盖遵循系统代理的应用）；TUN strict_route 在进程运行期生效',
    enabled: true
  },
  { id: 'netshield', title: 'NetShield 广告与追踪拦截', desc: '通过 sing-box reject 规则阻断常见广告联盟、遥测与追踪域名', enabled: true },
  { id: 'pqkem', title: '会话指纹轮换显示', desc: '在连接中枢周期刷新会话指纹标识（实际加密算法由节点协议决定）', enabled: true },
  { id: 'lan', title: '局域网设备直连 (LAN)', desc: '允许直连访问本地私有网段 NAS、路由器、打印机与局域网调试端口', enabled: true }
];

export const DEFAULT_VAULT_SPLIT_APPS: SplitAppRule[] = [
  { id: 'browser', name: 'Arc / Chrome / Edge 浏览器', proc: 'chrome.exe, msedge.exe, arc.exe', executables: ['chrome.exe', 'msedge.exe', 'arc.exe'], mode: 'proxy' },
  { id: 'terminal', name: 'Terminal / Git / Docker', proc: 'git.exe, ssh.exe, docker.exe', executables: ['git.exe', 'ssh.exe', 'docker.exe', 'node.exe'], mode: 'proxy' },
  { id: 'wechat', name: '微信 / QQ / 国内通讯', proc: 'WeChat.exe, Weixin.exe, QQ.exe', executables: ['WeChat.exe', 'Weixin.exe', 'QQ.exe'], mode: 'bypass' },
  { id: 'steam', name: 'Steam 游戏平台', proc: 'steam.exe, steamwebhelper.exe', executables: ['steam.exe', 'steamwebhelper.exe'], mode: 'bypass' },
  { id: 'spotify', name: 'Spotify / 流媒体客户端', proc: 'Spotify.exe', executables: ['Spotify.exe'], mode: 'proxy' }
];

const DEFAULT_VAULT: VaultState = {
  customNodes: [],
  subscriptions: [],
  activeNodeId: null,
  entryNodeId: null,
  multiHop: false,
  protocol: 'wireguard',
  routingMode: 'rule',
  takeoverMode: 'system-proxy',
  security: DEFAULT_VAULT_SECURITY,
  autopilot: DEFAULT_VAULT_AUTOPILOT,
  splitApps: DEFAULT_VAULT_SPLIT_APPS,
  protectedApps: [],
  encryptedAtRest: false
};

const ENCRYPTION_UNAVAILABLE_WARNING =
  '系统加密存储（DPAPI）当前不可用：为避免明文落盘，订阅与节点凭据仅保留在本次会话内存中，不会以明文写入磁盘。';

function getElectronSafeStorageProvider(): VaultCryptoProvider {
  return {
    isEncryptionAvailable: () => {
      try {
        // Lazy require so unit tests can run SecureVault outside Electron runtime
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const electron = require('electron') as { safeStorage?: VaultCryptoProvider };
        return Boolean(electron.safeStorage?.isEncryptionAvailable());
      } catch {
        return false;
      }
    },
    encryptString: (plainText: string) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const electron = require('electron') as { safeStorage: VaultCryptoProvider };
      return electron.safeStorage.encryptString(plainText);
    },
    decryptString: (encrypted: Buffer) => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const electron = require('electron') as { safeStorage: VaultCryptoProvider };
      return electron.safeStorage.decryptString(encrypted);
    }
  };
}

function mergeToggleList<T extends { id: string }>(defaults: T[], saved: unknown): T[] {
  if (!Array.isArray(saved) || saved.length === 0) {
    return defaults.map((d) => ({ ...d }));
  }
  const byId = new Map<string, Record<string, unknown>>();
  for (const item of saved) {
    if (item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string') {
      byId.set((item as { id: string }).id, item as Record<string, unknown>);
    }
  }
  return defaults.map((def) => {
    const found = byId.get(def.id);
    if (!found) return { ...def };
    return {
      ...def,
      ...(typeof found.enabled === 'boolean' ? { enabled: found.enabled } : {})
    };
  });
}

function normalizeSplitApps(saved: unknown): SplitAppRule[] {
  if (!Array.isArray(saved) || saved.length === 0) {
    return DEFAULT_VAULT_SPLIT_APPS.map((a) => ({ ...a, executables: [...a.executables] }));
  }
  const valid: SplitAppRule[] = [];
  for (const item of saved) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<SplitAppRule>;
    if (typeof rec.id === 'string' && typeof rec.name === 'string' && Array.isArray(rec.executables) && rec.executables.length > 0) {
      valid.push({
        id: rec.id,
        name: rec.name,
        proc: typeof rec.proc === 'string' ? rec.proc : rec.executables.join(', '),
        executables: rec.executables.map((e) => String(e).trim()).filter(Boolean),
        mode: rec.mode === 'bypass' ? 'bypass' : 'proxy'
      });
    }
  }
  return valid.length > 0 ? valid : DEFAULT_VAULT_SPLIT_APPS.map((a) => ({ ...a, executables: [...a.executables] }));
}

function normalizeProtectedApps(saved: unknown): ProtectedAppItem[] {
  if (!Array.isArray(saved)) return [];
  const valid: ProtectedAppItem[] = [];
  for (const item of saved) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<ProtectedAppItem>;
    if (typeof rec.id === 'string' && typeof rec.name === 'string' && typeof rec.exePath === 'string' && typeof rec.exeName === 'string') {
      valid.push({
        id: rec.id,
        name: rec.name,
        exePath: rec.exePath,
        exeName: rec.exeName,
        args: typeof rec.args === 'string' ? rec.args : undefined,
        targetUrl: typeof rec.targetUrl === 'string' ? rec.targetUrl : undefined,
        kind:
          rec.kind === 'electron-client' ||
          rec.kind === 'isolated-browser' ||
          rec.kind === 'ai-terminal' ||
          rec.kind === 'custom-exe'
            ? rec.kind
            : 'custom-exe',
        pinnedNodeId: typeof rec.pinnedNodeId === 'string' ? rec.pinnedNodeId : null,
        blockRestrictedRegions: rec.blockRestrictedRegions !== false,
        guardWhenLocked: rec.guardWhenLocked !== false,
        killOnDisconnect: rec.killOnDisconnect !== false
      });
    }
  }
  return valid;
}

/**
 * Windows DPAPI-backed encrypted storage via Electron safeStorage.
 * - Preserves existing encrypted (VEIL1) vaults and transparently upgrades legacy VEIL0 files when DPAPI is available.
 * - NEVER silently writes plaintext credentials to disk when OS encryption is unavailable; keeps state in memory and surfaces a clear warning.
 */
export class SecureVault {
  private filePath: string;
  private state: VaultState;
  private cryptoProvider: VaultCryptoProvider;

  constructor(userDataDir: string, cryptoProvider?: VaultCryptoProvider) {
    fs.mkdirSync(userDataDir, { recursive: true });
    this.filePath = path.join(userDataDir, 'vault.enc');
    this.cryptoProvider = cryptoProvider ?? getElectronSafeStorageProvider();
    this.state = this.loadFromDisk();
  }

  private canEncrypt(): boolean {
    try {
      return this.cryptoProvider.isEncryptionAvailable();
    } catch {
      return false;
    }
  }

  private writeEncryptedToDisk(stateToSave: VaultState): void {
    const cleanPayload: VaultState = {
      ...stateToSave,
      encryptedAtRest: true
    };
    delete cleanPayload.storageWarning;
    const cipher = this.cryptoProvider.encryptString(JSON.stringify(cleanPayload));
    fs.writeFileSync(this.filePath, Buffer.concat([Buffer.from('VEIL1', 'ascii'), cipher]));
    restrictFilePermissions(this.filePath);
  }

  private loadFromDisk(): VaultState {
    const canEnc = this.canEncrypt();
    if (!fs.existsSync(this.filePath)) {
      return {
        ...DEFAULT_VAULT,
        encryptedAtRest: canEnc,
        storageWarning: canEnc ? undefined : ENCRYPTION_UNAVAILABLE_WARNING
      };
    }
    try {
      const raw = fs.readFileSync(this.filePath);
      const header = raw.subarray(0, 5).toString('ascii');
      let jsonStr = '';
      let migratedLegacyPlaintext = false;

      if (header === 'VEIL1') {
        if (!canEnc) {
          return {
            ...DEFAULT_VAULT,
            encryptedAtRest: false,
            storageWarning: '检测到已加密的凭据库，但当前系统 DPAPI 解密不可用；未覆盖磁盘数据。'
          };
        }
        jsonStr = this.cryptoProvider.decryptString(raw.subarray(5));
      } else if (header === 'VEIL0') {
        jsonStr = raw.subarray(5).toString('utf8');
        migratedLegacyPlaintext = true;
      } else {
        return {
          ...DEFAULT_VAULT,
          encryptedAtRest: canEnc,
          storageWarning: canEnc ? undefined : ENCRYPTION_UNAVAILABLE_WARNING
        };
      }

      const parsed = JSON.parse(jsonStr) as Partial<VaultState>;
      const routingMode =
        parsed.routingMode === 'global' || parsed.routingMode === 'direct' || parsed.routingMode === 'rule'
          ? parsed.routingMode
          : 'rule';

      const takeoverMode =
        parsed.takeoverMode === 'tun' || parsed.takeoverMode === 'isolated' || parsed.takeoverMode === 'system-proxy'
          ? parsed.takeoverMode
          : 'system-proxy';

      const loaded: VaultState = {
        ...DEFAULT_VAULT,
        ...parsed,
        routingMode,
        takeoverMode,
        customNodes: Array.isArray(parsed.customNodes) ? parsed.customNodes : [],
        subscriptions: Array.isArray(parsed.subscriptions) ? parsed.subscriptions : [],
        security: mergeToggleList(DEFAULT_VAULT_SECURITY, parsed.security),
        autopilot: mergeToggleList(DEFAULT_VAULT_AUTOPILOT, parsed.autopilot),
        splitApps: normalizeSplitApps(parsed.splitApps),
        protectedApps: normalizeProtectedApps(parsed.protectedApps),
        encryptedAtRest: canEnc,
        storageWarning: canEnc
          ? undefined
          : '已读取历史未加密数据，但系统加密当前不可用：不会继续以明文落盘保存新变更。'
      };

      // Upgrade legacy VEIL0 plaintext file immediately to DPAPI VEIL1 when encryption is available
      if (migratedLegacyPlaintext && canEnc) {
        this.writeEncryptedToDisk(loaded);
      }

      return loaded;
    } catch {
      return {
        ...DEFAULT_VAULT,
        encryptedAtRest: canEnc,
        storageWarning: canEnc ? undefined : ENCRYPTION_UNAVAILABLE_WARNING
      };
    }
  }

  getState(): VaultState {
    return this.state;
  }

  update(patch: Partial<VaultState>): VaultState {
    const encrypted = this.canEncrypt();
    const nextState: VaultState = {
      ...this.state,
      ...patch,
      encryptedAtRest: encrypted,
      storageWarning: encrypted ? undefined : ENCRYPTION_UNAVAILABLE_WARNING
    };

    if (encrypted) {
      try {
        this.writeEncryptedToDisk(nextState);
        this.state = nextState;
      } catch {
        this.state = {
          ...nextState,
          encryptedAtRest: false,
          storageWarning: 'DPAPI 加密写入失败：已拒绝明文落盘，当前修改仅保留在内存中。'
        };
      }
    } else {
      // Explicitly do NOT write plaintext credentials to disk
      this.state = nextState;
    }

    return this.state;
  }
}

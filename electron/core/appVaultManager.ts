import { ChildProcess, execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  AppVaultRuntimeState,
  LaunchAppResult,
  ProtectedAppCandidate,
  ProtectedAppItem,
  ResolvedDroppedApp,
  TakeoverMode,
  TelemetrySnapshot,
  VpnNode
} from '../types';
import { RuntimePorts } from './configBuilder';

const execFileAsync = promisify(execFile);

const RESTRICTED_REGION_CODES = new Set(['HK', 'MO', 'CN', 'RU', 'BY', 'IR', 'KP']);
const RESTRICTED_REGION_NAME_RE = /香港|hong\s*kong|\bhk\b|澳门|macau|macao|中国大陆|俄罗斯|russia/i;

/**
 * System-wide shared binaries must NEVER be killed by global image name (`taskkill /IM`),
 * only by the specific isolated PID tree spawned inside VEIL App Vault.
 */
const SHARED_SYSTEM_BINARIES = new Set([
  'chrome.exe',
  'msedge.exe',
  'brave.exe',
  'firefox.exe',
  'arc.exe',
  'powershell.exe',
  'pwsh.exe',
  'cmd.exe',
  'wt.exe',
  'explorer.exe'
]);

export function isRestrictedAiNode(node: VpnNode | null | undefined): boolean {
  if (!node) return false;
  if (RESTRICTED_REGION_CODES.has(node.code.toUpperCase())) return true;
  return RESTRICTED_REGION_NAME_RE.test(`${node.country} ${node.city}`);
}

export function isSharedSystemExecutable(exeName: string, kind: ProtectedAppItem['kind']): boolean {
  if (kind === 'isolated-browser' || kind === 'ai-terminal') return true;
  return SHARED_SYSTEM_BINARIES.has(exeName.trim().toLowerCase());
}

export interface AppVaultManagerDeps {
  listRunningExeNames?: () => Promise<Set<string>>;
  killByPidTree?: (pid: number) => Promise<void>;
  killByImageName?: (exeName: string) => Promise<void>;
  spawnApp?: (exePath: string, args: string[], env: NodeJS.ProcessEnv, cwd: string) => ChildProcess;
  fileExists?: (filePath: string) => boolean;
  disableGuardLoop?: boolean;
}

async function defaultListRunningExeNames(): Promise<Set<string>> {
  if (process.platform !== 'win32') return new Set();
  try {
    const { stdout } = await execFileAsync('tasklist.exe', ['/FO', 'CSV', '/NH'], {
      windowsHide: true,
      timeout: 3000
    });
    const names = new Set<string>();
    for (const line of stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('"')) continue;
      const endQuote = trimmed.indexOf('"', 1);
      if (endQuote > 1) {
        names.add(trimmed.slice(1, endQuote).toLowerCase());
      }
    }
    return names;
  } catch {
    return new Set();
  }
}

async function defaultKillByPidTree(pid: number): Promise<void> {
  if (!pid || pid <= 0) return;
  if (process.platform === 'win32') {
    try {
      await execFileAsync('taskkill.exe', ['/F', '/T', '/PID', String(pid)], {
        windowsHide: true,
        timeout: 3500
      });
    } catch {
      // process may have already exited
    }
  } else {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // ignore
    }
  }
}

async function defaultKillByImageName(exeName: string): Promise<void> {
  if (!exeName || SHARED_SYSTEM_BINARIES.has(exeName.toLowerCase())) return;
  if (process.platform === 'win32') {
    try {
      await execFileAsync('taskkill.exe', ['/F', '/T', '/IM', exeName], {
        windowsHide: true,
        timeout: 3500
      });
    } catch {
      // process may have already exited
    }
  }
}

function defaultSpawnApp(exePath: string, args: string[], env: NodeJS.ProcessEnv, cwd: string): ChildProcess {
  const child = spawn(exePath, args, {
    cwd,
    env,
    windowsHide: false,
    detached: false,
    stdio: 'ignore'
  });
  return child;
}

function splitArgsString(raw?: string): string[] {
  if (!raw || !raw.trim()) return [];
  const matches = raw.match(/(?:[^\s"]+|"[^"]*")+/g);
  if (!matches) return [];
  return matches.map((m) => m.replace(/^"|"$/g, ''));
}

/**
 * Resolves Squirrel.Windows `Update.exe --processStart "App.exe"` targets to the actual
 * latest `app-*\App.exe` (or stub `App.exe`) binary so `--proxy-server` flags and ProcessGuard
 * attach directly to the real client executable instead of Squirrel's short-lived updater stub.
 */
export function resolveSquirrelTarget(targetPath: string, shortcutArgs?: string): { exePath: string; exeName: string; args?: string } {
  const base = path.basename(targetPath);
  if (base.toLowerCase() !== 'update.exe') {
    return { exePath: targetPath, exeName: base, args: shortcutArgs?.trim() || undefined };
  }

  const rootDir = path.dirname(targetPath);
  const match = shortcutArgs?.match(/--processStart\s+(?:"([^"]+)"|([^\s]+))/i);
  const wantedExe = match ? (match[1] || match[2]).trim() : '';

  if (wantedExe) {
    // Prefer latest `app-*` subdirectory executable so Electron receives `--proxy-server` flags directly
    try {
      if (fs.existsSync(rootDir)) {
        const appDirs = fs
          .readdirSync(rootDir, { withFileTypes: true })
          .filter((d) => d.isDirectory() && /^app-/i.test(d.name))
          .map((d) => d.name)
          .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));

        for (const sub of appDirs) {
          const candidate = path.join(rootDir, sub, wantedExe);
          if (fs.existsSync(candidate)) {
            return { exePath: candidate, exeName: path.basename(candidate) };
          }
        }

        const stubCandidate = path.join(rootDir, wantedExe);
        if (fs.existsSync(stubCandidate)) {
          return { exePath: stubCandidate, exeName: path.basename(stubCandidate) };
        }
      }
    } catch {
      // fallback below
    }
    return { exePath: targetPath, exeName: wantedExe, args: shortcutArgs?.trim() || undefined };
  }

  return { exePath: targetPath, exeName: base, args: shortcutArgs?.trim() || undefined };
}

/**
 * Resolves a dragged-and-dropped file (`.lnk` desktop shortcut, `.exe`, `.cmd`, or `.bat`)
 * into a clean ProtectedApp executable target.
 */
export async function resolveDroppedAppFile(
  droppedPath: string,
  readShortcutFn?: (lnkPath: string) => { target: string; args?: string } | null
): Promise<ResolvedDroppedApp> {
  const cleaned = droppedPath.trim().replace(/^"|"$/g, '');
  if (!cleaned) {
    return { ok: false, message: '未获取到拖入的文件路径，请从桌面或资源管理器直接拖入快捷方式或 .exe 程序' };
  }
  if (!fs.existsSync(cleaned)) {
    return { ok: false, message: `文件不存在：${cleaned}` };
  }

  const ext = path.extname(cleaned).toLowerCase();
  const displayFromDrop = path.basename(cleaned, path.extname(cleaned)).replace(/\s*-\s*快捷方式$/i, '').trim();

  if (ext === '.exe' || ext === '.cmd' || ext === '.bat') {
    const resolved = resolveSquirrelTarget(cleaned);
    return {
      ok: true,
      exePath: resolved.exePath,
      exeName: resolved.exeName,
      name: displayFromDrop || path.basename(resolved.exePath, path.extname(resolved.exePath))
    };
  }

  if (ext === '.lnk') {
    let target = '';
    let args = '';

    if (readShortcutFn) {
      try {
        const res = readShortcutFn(cleaned);
        if (res?.target) {
          target = res.target;
          args = res.args || '';
        }
      } catch {
        // fallback to PowerShell WScript.Shell below
      }
    }

    if (!target && process.platform === 'win32') {
      try {
        const escaped = cleaned.replace(/'/g, "''");
        const ps = `$s = (New-Object -ComObject WScript.Shell).CreateShortcut('${escaped}'); Write-Output ($s.TargetPath + '|||' + $s.Arguments)`;
        const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
          windowsHide: true,
          timeout: 4000
        });
        const [tPart, aPart] = stdout.trim().split('|||');
        if (tPart && tPart.trim()) {
          target = tPart.trim();
          args = (aPart || '').trim();
        }
      } catch {
        // ignore
      }
    }

    if (!target || !fs.existsSync(target)) {
      return { ok: false, message: `无法解析该快捷方式指向的程序：${displayFromDrop}` };
    }

    const targetExt = path.extname(target).toLowerCase();
    if (!['.exe', '.cmd', '.bat'].includes(targetExt)) {
      return { ok: false, message: `快捷方式指向的不是可执行程序 (${path.basename(target)})` };
    }

    const resolved = resolveSquirrelTarget(target, args);
    return {
      ok: true,
      exePath: resolved.exePath,
      exeName: resolved.exeName,
      name: displayFromDrop || path.basename(resolved.exePath, path.extname(resolved.exePath)),
      args: resolved.args
    };
  }

  return {
    ok: false,
    message: '请拖入桌面快捷方式 (.lnk) 或客户端程序 (.exe)'
  };
}

export function scanInstalledAppCandidates(): ProtectedAppCandidate[] {
  const candidates: ProtectedAppCandidate[] = [];
  const localAppData = process.env.LOCALAPPDATA || '';
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';

  // 1. Claude Desktop Client
  const claudePaths = [
    path.join(localAppData, 'AnthropicClaude', 'claude.exe'),
    path.join(localAppData, 'AnthropicClaude', 'Claude.exe'),
    path.join(localAppData, 'Programs', 'Claude', 'Claude.exe'),
    path.join(localAppData, 'Programs', 'AnthropicClaude', 'Claude.exe')
  ];
  for (const p of claudePaths) {
    if (p && fs.existsSync(p)) {
      candidates.push({
        name: 'Claude 桌面客户端',
        exePath: p,
        exeName: path.basename(p),
        kind: 'electron-client',
        desc: '检测到本机已安装 Claude 桌面端（强制注入代理 + 未开 VPN 拦截启动 + 断线急停）'
      });
      break;
    }
  }

  // 2. ChatGPT Desktop / Cursor / VS Code
  const extraClients: Array<{ name: string; paths: string[]; desc: string }> = [
    {
      name: 'Cursor AI 编辑器',
      paths: [
        path.join(localAppData, 'Programs', 'cursor', 'Cursor.exe'),
        path.join(programFiles, 'Cursor', 'Cursor.exe')
      ],
      desc: '锁定 Cursor 走 VEIL 专属安全节点，防止地区跳变'
    },
    {
      name: 'ChatGPT 桌面客户端',
      paths: [path.join(localAppData, 'Programs', 'ChatGPT', 'ChatGPT.exe')],
      desc: '锁定 ChatGPT 客户端走 VEIL 加密隧道'
    }
  ];
  for (const item of extraClients) {
    const found = item.paths.find((p) => p && fs.existsSync(p));
    if (found) {
      candidates.push({
        name: item.name,
        exePath: found,
        exeName: path.basename(found),
        kind: 'electron-client',
        desc: item.desc
      });
    }
  }

  // 3. Isolated Anti-Ban AI Browser Sandbox (Edge / Chrome with dedicated profile, WebRTC UDP block & DNS shield)
  const browserChecks = [
    {
      label: 'Claude 网页版 · Edge 独立防封沙盒',
      paths: [
        path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
      ]
    },
    {
      label: 'Claude 网页版 · Chrome 独立防封沙盒',
      paths: [
        path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
        path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe')
      ]
    }
  ];
  for (const b of browserChecks) {
    const found = b.paths.find((p) => p && fs.existsSync(p));
    if (found) {
      candidates.push({
        name: b.label,
        exePath: found,
        exeName: path.basename(found),
        kind: 'isolated-browser',
        targetUrl: 'https://claude.ai',
        desc: '完全隔离旧封号 Cookie 的全新独立浏览器沙盒（禁用 WebRTC 漏 IP + 强制远程 DNS + 不影响日常浏览器）'
      });
    }
  }

  // 4. Dedicated AI Encrypted PowerShell Terminal (for Claude Code CLI / Python / Node)
  const psPath = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  if (fs.existsSync(psPath)) {
    candidates.push({
      name: 'Claude Code 专用加密终端 (PowerShell)',
      exePath: psPath,
      exeName: 'powershell.exe',
      kind: 'ai-terminal',
      desc: '自动注入 VEIL 加密代理环境变量的独立终端窗口，适合安全运行 claude / node / python / git'
    });
  }

  return candidates;
}

export class AppVaultManager {
  private userDataDir: string;
  private deps: AppVaultManagerDeps;
  private getApps: () => ProtectedAppItem[];
  private getNodes: () => VpnNode[];
  private getTakeoverMode: () => TakeoverMode;
  private getTelemetry: () => TelemetrySnapshot;
  private getPorts: () => RuntimePorts;
  private onRuntimeChanged: (state: AppVaultRuntimeState) => void;
  private onInterceptAlert?: (msg: string) => void;

  private spawnedByAppId = new Map<string, Set<number>>();
  private authorizedExeNames = new Map<string, number>(); // exeLower -> authorizedTimestamp
  private runningAppIds = new Set<string>();
  private lastInterceptedMsg: string | undefined;
  private lastInterceptedAt: string | undefined;
  private guardTimer: NodeJS.Timeout | null = null;
  private checking = false;

  constructor(opts: {
    userDataDir: string;
    getApps: () => ProtectedAppItem[];
    getNodes: () => VpnNode[];
    getTakeoverMode: () => TakeoverMode;
    getTelemetry: () => TelemetrySnapshot;
    getPorts: () => RuntimePorts;
    onRuntimeChanged: (state: AppVaultRuntimeState) => void;
    onInterceptAlert?: (msg: string) => void;
    deps?: AppVaultManagerDeps;
  }) {
    this.userDataDir = opts.userDataDir;
    this.getApps = opts.getApps;
    this.getNodes = opts.getNodes;
    this.getTakeoverMode = opts.getTakeoverMode;
    this.getTelemetry = opts.getTelemetry;
    this.getPorts = opts.getPorts;
    this.onRuntimeChanged = opts.onRuntimeChanged;
    this.onInterceptAlert = opts.onInterceptAlert;
    this.deps = opts.deps ?? {};

    if (!this.deps.disableGuardLoop) {
      this.startGuardLoop();
    }
  }

  getRuntimeState(): AppVaultRuntimeState {
    const apps = this.getApps();
    const guardActive = apps.some((a) => a.guardWhenLocked || a.killOnDisconnect);
    return {
      runningAppIds: Array.from(this.runningAppIds),
      guardActive,
      lastInterceptedMsg: this.lastInterceptedMsg,
      lastInterceptedAt: this.lastInterceptedAt
    };
  }

  private emitRuntime(): void {
    this.onRuntimeChanged(this.getRuntimeState());
  }

  private getActiveNode(): VpnNode | null {
    const snap = this.getTelemetry();
    const nodes = this.getNodes();
    if (!snap.activeNodeId) return null;
    return nodes.find((n) => n.id === snap.activeNodeId) ?? null;
  }

  /**
   * Builds proxy environment variables pointing strictly to VEIL's active local proxy ports.
   */
  buildInjectedEnv(ports: RuntimePorts): NodeJS.ProcessEnv {
    const httpProxy = `http://127.0.0.1:${ports.mixedPort}`;
    const socksProxy = `socks5://127.0.0.1:${ports.socksPort}`;
    const noProxy = 'localhost,127.0.0.1,::1';
    return {
      ...process.env,
      HTTP_PROXY: httpProxy,
      HTTPS_PROXY: httpProxy,
      ALL_PROXY: socksProxy,
      NO_PROXY: noProxy,
      http_proxy: httpProxy,
      https_proxy: httpProxy,
      all_proxy: socksProxy,
      no_proxy: noProxy
    };
  }

  /**
   * Builds command-line arguments with Chromium proxy, remote DNS & WebRTC UDP leak protection.
   */
  buildLaunchArgs(app: ProtectedAppItem, ports: RuntimePorts, snap: TelemetrySnapshot, activeNode: VpnNode | null): string[] {
    const extra = splitArgsString(app.args);
    if (app.kind === 'isolated-browser') {
      const profileDir = path.join(this.userDataDir, 'isolated-profiles', app.id.replace(/[^a-zA-Z0-9_-]/g, '_'));
      fs.mkdirSync(profileDir, { recursive: true });
      return [
        `--user-data-dir=${profileDir}`,
        `--proxy-server=http://127.0.0.1:${ports.mixedPort}`,
        '--proxy-bypass-list=<-loopback>',
        '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--disable-features=WebRtcHideLocalIpsWithMdns',
        '--no-first-run',
        '--no-default-browser-check',
        ...extra,
        app.targetUrl || 'https://claude.ai'
      ];
    }

    if (app.kind === 'ai-terminal') {
      const nodeDesc = activeNode ? `${activeNode.country} · ${activeNode.city}` : '加密出口';
      const banner = [
        `$Host.UI.RawUI.WindowTitle = 'VEIL AI 加密保险箱终端 (:${ports.mixedPort})'`,
        `Write-Host '============================================================' -ForegroundColor Cyan`,
        `Write-Host ' [VEIL 应用保险箱 · AI 防封加密终端已就绪]' -ForegroundColor Green`,
        `Write-Host ' 绑定加密端口 : http://127.0.0.1:${ports.mixedPort} / socks5://127.0.0.1:${ports.socksPort}' -ForegroundColor Gray`,
        `Write-Host ' 当前保护出口 : ${snap.activeIp} (${nodeDesc.replace(/'/g, '')})' -ForegroundColor Gray`,
        `Write-Host ' 断线急停保护 : 已开启（VPN 断开时本终端将自动安全关闭）' -ForegroundColor Yellow`,
        `Write-Host '============================================================' -ForegroundColor Cyan`
      ].join('; ');
      return ['-NoLogo', '-NoExit', '-Command', banner, ...extra];
    }

    if (app.kind === 'electron-client') {
      return [
        `--proxy-server=http://127.0.0.1:${ports.mixedPort}`,
        '--proxy-bypass-list=<-loopback>',
        '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        ...extra
      ];
    }

    return extra;
  }

  /**
   * Launches a protected app ONLY after verifying tunnel status and region safety.
   */
  async launchAuthorizedApp(appId: string): Promise<LaunchAppResult> {
    const app = this.getApps().find((a) => a.id === appId);
    if (!app) {
      return { ok: false, message: '未找到该受保护应用配置' };
    }

    const existsFn = this.deps.fileExists ?? ((p: string) => fs.existsSync(p));
    if (!existsFn(app.exePath)) {
      return { ok: false, message: `未找到客户端可执行文件：${app.exePath}` };
    }

    const snap = this.getTelemetry();
    if (snap.status !== 'connected' || snap.engineMode !== 'live') {
      return {
        ok: false,
        needsConnect: true,
        targetNodeId: app.pinnedNodeId || undefined,
        message: 'VEIL 加密隧道尚未连接，已阻止客户端裸连启动'
      };
    }

    const activeNode = this.getActiveNode();
    if (app.blockRestrictedRegions && isRestrictedAiNode(activeNode)) {
      return {
        ok: false,
        message: `当前连接的是受限地区节点（${activeNode?.country ?? '香港/受限区'}），为防止 Claude/AI 封号已阻止启动！请先切换至美国、日本或新加坡等节点。`
      };
    }

    const ports = this.getPorts();
    const exeLower = app.exeName.toLowerCase();
    const isShared = isSharedSystemExecutable(app.exeName, app.kind);

    // Ensure no lingering unproxied background instance of a standalone Electron app holds single-instance lock
    if (!isShared && !this.authorizedExeNames.has(exeLower)) {
      const killImg = this.deps.killByImageName ?? defaultKillByImageName;
      await killImg(app.exeName);
    }

    if (!isShared) {
      this.authorizedExeNames.set(exeLower, Date.now());
    }

    const args = this.buildLaunchArgs(app, ports, snap, activeNode);
    const env = this.buildInjectedEnv(ports);
    const cwd = path.dirname(app.exePath) || process.cwd();
    const spawnFn = this.deps.spawnApp ?? defaultSpawnApp;

    try {
      const child = spawnFn(app.exePath, args, env, cwd);
      const pid = child.pid;
      if (pid) {
        let pidSet = this.spawnedByAppId.get(app.id);
        if (!pidSet) {
          pidSet = new Set();
          this.spawnedByAppId.set(app.id, pidSet);
        }
        pidSet.add(pid);
        this.runningAppIds.add(app.id);
        this.emitRuntime();

        child.on('exit', () => {
          pidSet?.delete(pid);
          if (!pidSet || pidSet.size === 0) {
            if (isShared) {
              this.runningAppIds.delete(app.id);
              this.emitRuntime();
            }
          }
        });
      }

      child.on('error', () => {
        this.runningAppIds.delete(app.id);
        this.emitRuntime();
      });

      return {
        ok: true,
        message: `已通过 VEIL 加密通道 (127.0.0.1:${ports.mixedPort} · ${activeNode?.country ?? snap.activeIp}) 安全启动「${app.name}」`
      };
    } catch (err) {
      if (!isShared) {
        this.authorizedExeNames.delete(exeLower);
      }
      return {
        ok: false,
        message: `启动失败: ${err instanceof Error ? err.message : String(err)}`
      };
    }
  }

  async stopProtectedApp(appId: string): Promise<void> {
    const app = this.getApps().find((a) => a.id === appId);
    if (!app) return;

    const killPid = this.deps.killByPidTree ?? defaultKillByPidTree;
    const killImg = this.deps.killByImageName ?? defaultKillByImageName;

    const pids = this.spawnedByAppId.get(app.id);
    if (pids) {
      for (const pid of Array.from(pids)) {
        await killPid(pid);
      }
      pids.clear();
    }

    if (!isSharedSystemExecutable(app.exeName, app.kind)) {
      this.authorizedExeNames.delete(app.exeName.toLowerCase());
      await killImg(app.exeName);
    }

    this.runningAppIds.delete(app.id);
    this.emitRuntime();
  }

  /**
   * Emergency Kill-Switch for Protected Apps: called immediately when VPN disconnects, crashes,
   * or switches onto a restricted region node (e.g. HK).
   */
  async handleTunnelLost(reason: 'disconnect' | 'crash' | 'shutdown' | 'restricted-region'): Promise<number> {
    const apps = this.getApps();
    const killPid = this.deps.killByPidTree ?? defaultKillByPidTree;
    const killImg = this.deps.killByImageName ?? defaultKillByImageName;
    let terminatedCount = 0;

    this.authorizedExeNames.clear();

    for (const app of apps) {
      if (!app.killOnDisconnect && reason !== 'restricted-region') continue;
      if (reason === 'restricted-region' && !app.blockRestrictedRegions) continue;

      let killedThisApp = false;
      const pids = this.spawnedByAppId.get(app.id);
      if (pids && pids.size > 0) {
        for (const pid of Array.from(pids)) {
          await killPid(pid);
        }
        pids.clear();
        killedThisApp = true;
      }

      if (!isSharedSystemExecutable(app.exeName, app.kind)) {
        if (this.runningAppIds.has(app.id)) {
          killedThisApp = true;
        }
        await killImg(app.exeName);
      }

      if (killedThisApp) {
        terminatedCount++;
      }
      this.runningAppIds.delete(app.id);
    }

    if (terminatedCount > 0) {
      const nowStr = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      this.lastInterceptedAt = nowStr;
      this.lastInterceptedMsg =
        reason === 'restricted-region'
          ? `检测到切换至受限地区节点，已紧急关闭 ${terminatedCount} 个受保护 AI 客户端以防封号`
          : `VPN 隧道已断开，断线急停已自动关闭 ${terminatedCount} 个受保护客户端防止真实 IP 泄露`;
      this.onInterceptAlert?.(this.lastInterceptedMsg);
    }

    this.emitRuntime();
    return terminatedCount;
  }

  /**
   * Single pass of ProcessGuard:
   * - Updates live running status of protected apps
   * - Intercepts & kills guarded standalone apps (`Claude.exe`, etc.) launched outside VEIL
   *   or while VEIL is disconnected / connected to a restricted region (e.g. HK).
   */
  async checkProcessesOnce(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      const apps = this.getApps();
      if (apps.length === 0) {
        if (this.runningAppIds.size > 0) {
          this.runningAppIds.clear();
          this.emitRuntime();
        }
        return;
      }

      const listFn = this.deps.listRunningExeNames ?? defaultListRunningExeNames;
      const killImg = this.deps.killByImageName ?? defaultKillByImageName;
      const runningExes = await listFn();
      const snap = this.getTelemetry();
      const activeNode = this.getActiveNode();
      const takeoverMode = this.getTakeoverMode();
      const tunnelSafe = snap.status === 'connected' && snap.engineMode === 'live';

      let changed = false;

      for (const app of apps) {
        const isShared = isSharedSystemExecutable(app.exeName, app.kind);
        if (isShared) {
          // Shared browsers/terminals are tracked strictly by spawned PIDs
          const pids = this.spawnedByAppId.get(app.id);
          const hasLivePid = Boolean(pids && pids.size > 0);
          if (hasLivePid !== this.runningAppIds.has(app.id)) {
            if (hasLivePid) this.runningAppIds.add(app.id);
            else this.runningAppIds.delete(app.id);
            changed = true;
          }
          continue;
        }

        const exeLower = app.exeName.toLowerCase();
        const isProcessPresent = runningExes.has(exeLower);
        const authTime = this.authorizedExeNames.get(exeLower);

        // Clear authorization once the standalone client has completely exited (after 4s spawn grace window)
        if (!isProcessPresent && authTime && Date.now() - authTime > 4000) {
          this.authorizedExeNames.delete(exeLower);
        }

        if (!isProcessPresent) {
          if (this.runningAppIds.delete(app.id)) {
            changed = true;
          }
          continue;
        }

        // Process IS running on Windows! Check if it must be intercepted & blocked:
        const restrictedNow = app.blockRestrictedRegions && isRestrictedAiNode(activeNode);
        const unauthorizedInIsolated = takeoverMode === 'isolated' && !authTime;
        const unauthorizedOutsideVault = !authTime;

        if (app.guardWhenLocked && (!tunnelSafe || restrictedNow || unauthorizedInIsolated || unauthorizedOutsideVault)) {
          await killImg(app.exeName);
          this.authorizedExeNames.delete(exeLower);
          this.runningAppIds.delete(app.id);
          changed = true;

          const nowStr = new Date().toLocaleTimeString('zh-CN', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
          });
          this.lastInterceptedAt = nowStr;
          this.lastInterceptedMsg = !tunnelSafe
            ? `已拦截「${app.name}」裸连启动：未开启 VEIL 加密隧道时禁止运行，请从 VEIL 应用保险箱启动`
            : restrictedNow
            ? `已拦截「${app.name}」在受限节点（${activeNode?.country ?? 'HK'}）下运行，请切换至美/日/新节点`
            : `已拦截外部直接打开「${app.name}」：请从 VEIL「应用保险箱」内点击启动以注入防泄露代理通道`;
          this.onInterceptAlert?.(this.lastInterceptedMsg);
        } else {
          if (!this.runningAppIds.has(app.id)) {
            this.runningAppIds.add(app.id);
            changed = true;
          }
        }
      }

      if (changed) {
        this.emitRuntime();
      }
    } finally {
      this.checking = false;
    }
  }

  private startGuardLoop(): void {
    this.guardTimer = setInterval(() => {
      void this.checkProcessesOnce();
    }, 2000);
  }

  async shutdown(): Promise<void> {
    if (this.guardTimer) {
      clearInterval(this.guardTimer);
      this.guardTimer = null;
    }
    await this.handleTunnelLost('shutdown');
  }
}

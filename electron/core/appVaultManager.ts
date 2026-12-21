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
  'explorer.exe',
  'chrome_proxy.exe'
]);

const SELF_BINARIES = new Set(['veil vpn.exe', 'veil-vpn.exe']);

/**
 * Parent Electron runtime environment variables that MUST be stripped before spawning
 * another Electron/Chromium app (such as Antigravity, Claude Desktop, or Cursor),
 * otherwise the child Electron app collides with VEIL's Crashpad pipe and fails to open!
 */
const ELECTRON_INTERNAL_ENV_KEYS = [
  'CHROME_CRASHPAD_PIPE_NAME',
  'ELECTRON_RUN_AS_NODE',
  'ELECTRON_NO_ASAR',
  'ELECTRON_ENABLE_LOGGING',
  'ELECTRON_ENABLE_STACK_DUMPING',
  'ELECTRON_NO_ATTACH_CONSOLE',
  'NODE_OPTIONS',
  'ORIGINAL_XDG_CURRENT_DESKTOP',
  'GDK_PIXBUF_MODULE_FILE'
];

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
  killUnderInstallDir?: (installDir: string) => Promise<void>;
  spawnApp?: (exePath: string, args: string[], env: NodeJS.ProcessEnv, cwd: string) => ChildProcess;
  fileExists?: (filePath: string) => boolean;
  relaunchSettleMs?: number;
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
  const lower = exeName.trim().toLowerCase();
  if (!lower || SHARED_SYSTEM_BINARIES.has(lower) || SELF_BINARIES.has(lower)) return;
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

/**
 * Terminates any lingering helper/backend child processes (e.g. `language_server_windows_x64.exe`
 * inside Antigravity/Cursor's install directory) so a freshly launched client restarts its entire
 * backend process tree with VEIL's proxy environment variables.
 */
async function defaultKillUnderInstallDir(installDir: string): Promise<void> {
  if (process.platform !== 'win32' || !installDir || installDir.length < 10) return;
  // Never run broad directory kill on Windows/Program Files root or shared browser folders
  if (/\\windows\b|\\system32\b|\\google\\chrome\b|\\microsoft\\edge\b|\\veil vpn\b/i.test(installDir)) {
    return;
  }
  try {
    const escapedDir = installDir.replace(/'/g, "''");
    const ps = `Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${escapedDir}', [System.StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
    await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      windowsHide: true,
      timeout: 4000
    });
  } catch {
    // non-fatal best-effort cleanup
  }
}

function defaultSpawnApp(exePath: string, args: string[], env: NodeJS.ProcessEnv, cwd: string): ChildProcess {
  return spawn(exePath, args, {
    cwd,
    env,
    windowsHide: false,
    detached: false,
    stdio: 'ignore'
  });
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
export function resolveSquirrelTarget(
  targetPath: string,
  shortcutArgs?: string
): { exePath: string; exeName: string; args?: string } {
  const base = path.basename(targetPath);
  if (base.toLowerCase() !== 'update.exe') {
    return { exePath: targetPath, exeName: base, args: shortcutArgs?.trim() || undefined };
  }

  const rootDir = path.dirname(targetPath);
  const match = shortcutArgs?.match(/--processStart\s+(?:"([^"]+)"|([^\s]+))/i);
  const wantedExe = match ? (match[1] || match[2]).trim() : '';

  if (wantedExe) {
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
    return { ok: false, message: '未获取到拖入的文件路径，请直接拖入桌面快捷方式 (.lnk) 或使用左侧桌面图标点选' };
  }
  if (!fs.existsSync(cleaned)) {
    return { ok: false, message: `文件不存在：${cleaned}` };
  }

  const ext = path.extname(cleaned).toLowerCase();
  const displayFromDrop = path.basename(cleaned, path.extname(cleaned)).replace(/\s*-\s*快捷方式$/i, '').trim();

  if (ext === '.exe' || ext === '.cmd' || ext === '.bat') {
    const resolved = resolveSquirrelTarget(cleaned);
    if (SELF_BINARIES.has(resolved.exeName.toLowerCase())) {
      return { ok: false, message: '无需将 VEIL VPN 自身放入应用保险箱' };
    }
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
    if (SELF_BINARIES.has(resolved.exeName.toLowerCase())) {
      return { ok: false, message: '无需将 VEIL VPN 自身放入应用保险箱' };
    }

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

/**
 * Scans the user's Desktop & Public Desktop shortcuts (`.lnk`) so users can add any desktop app
 * in 1 click without opening a folder browser or fighting Windows drag-and-drop quirks.
 */
export function scanDesktopShortcuts(
  readShortcutFn?: (lnkPath: string) => { target: string; args?: string } | null
): ProtectedAppCandidate[] {
  if (process.platform !== 'win32' || !readShortcutFn) return [];
  const userProfile = process.env.USERPROFILE || '';
  const publicDir = process.env.PUBLIC || 'C:\\Users\\Public';
  const dirs = [path.join(userProfile, 'Desktop'), path.join(publicDir, 'Desktop')];
  const seenTargets = new Set<string>();
  const results: ProtectedAppCandidate[] = [];

  for (const dir of dirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.toLowerCase().endsWith('.lnk')) continue;
      const fullLnk = path.join(dir, ent.name);
      try {
        const parsed = readShortcutFn(fullLnk);
        if (!parsed?.target || !fs.existsSync(parsed.target)) continue;
        if (path.extname(parsed.target).toLowerCase() !== '.exe') continue;
        const resolved = resolveSquirrelTarget(parsed.target, parsed.args);
        const lowerExe = resolved.exeName.toLowerCase();
        if (
          SELF_BINARIES.has(lowerExe) ||
          /unins|uninstall|setup|install/i.test(lowerExe) ||
          lowerExe === 'chrome_proxy.exe'
        ) {
          continue;
        }
        const key = resolved.exePath.toLowerCase();
        if (seenTargets.has(key)) continue;
        seenTargets.add(key);

        const label = ent.name.replace(/\.lnk$/i, '').replace(/\s*-\s*快捷方式$/i, '').trim();
        const isBrowser = /^(chrome|msedge|brave|firefox|arc)\.exe$/i.test(lowerExe);
        if (isBrowser) continue; // Browsers already have dedicated anti-ban sandbox presets

        results.push({
          name: label || resolved.exeName,
          exePath: resolved.exePath,
          exeName: resolved.exeName,
          kind: 'electron-client',
          desc: resolved.exeName
        });
      } catch {
        // ignore unreadable shortcut
      }
    }
  }

  // Put AI / Dev tools first for convenience
  results.sort((a, b) => {
    const score = (n: string) => (/claude|antigravity|cursor|chatgpt|grok|titan|telegram/i.test(n) ? 0 : 1);
    return score(a.name) - score(b.name) || a.name.localeCompare(b.name, 'zh-CN');
  });

  return results;
}

export function scanInstalledAppCandidates(): ProtectedAppCandidate[] {
  const candidates: ProtectedAppCandidate[] = [];
  const localAppData = process.env.LOCALAPPDATA || '';
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';

  // 1. Claude / Antigravity / Cursor / ChatGPT Desktop Clients
  const desktopClients: Array<{ name: string; paths: string[]; desc: string }> = [
    {
      name: 'Claude 桌面客户端',
      paths: [
        path.join(localAppData, 'AnthropicClaude', 'claude.exe'),
        path.join(localAppData, 'AnthropicClaude', 'Claude.exe'),
        path.join(localAppData, 'Programs', 'Claude', 'Claude.exe')
      ],
      desc: '锁定 Claude 桌面端走 VEIL 安全节点（未开 VPN 禁开 + 断线急停）'
    },
    {
      name: 'Antigravity (反重力 AI)',
      paths: [path.join(localAppData, 'Programs', 'antigravity', 'Antigravity.exe')],
      desc: '强制主程序与 language_server Go 子进程全程走 VEIL 独立通道，防快连抢流报错'
    },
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

  for (const item of desktopClients) {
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

  // 2. Isolated Anti-Ban AI Browser Sandbox (Edge / Chrome with dedicated profile, WebRTC UDP block & DNS shield)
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
        desc: '完全隔离旧封号 Cookie 的全新独立浏览器沙盒（禁用 QUIC/WebRTC 漏 IP + 不影响日常浏览器）'
      });
    }
  }

  // 3. Dedicated AI Encrypted PowerShell Terminal (for Claude Code CLI / Python / Node)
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

const ALERT_COOLDOWN_MS = 60_000;
const RESPAWN_WINDOW_MS = 15_000;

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
  private knownAppIds = new Set<string>();
  private preExistingExemptExes = new Set<string>(); // apps that were ALREADY running when user added them
  private lastAlertAtByExe = new Map<string, number>();
  private recentKillsByExe = new Map<string, number[]>();
  private pausedGuardUntilByExe = new Map<string, number>();

  private runningAppIds = new Set<string>();
  private unprotectedRunningAppIds = new Set<string>();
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

    // Do NOT pre-seed knownAppIds before the initial process scan: any protected app that is
    // ALREADY running before VEIL VPN opens should be exempted as pre-existing until the user
    // closes it or clicks "Takeover & Relaunch" inside App Vault.
    if (!this.deps.disableGuardLoop) {
      this.startGuardLoop();
    }
  }

  getRuntimeState(): AppVaultRuntimeState {
    const apps = this.getApps();
    const guardActive = apps.some((a) => a.guardWhenLocked || a.killOnDisconnect);
    return {
      runningAppIds: Array.from(this.runningAppIds),
      unprotectedRunningAppIds: Array.from(this.unprotectedRunningAppIds),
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

  private recordAlertThrottled(exeKey: string, msg: string): void {
    const now = Date.now();
    const last = this.lastAlertAtByExe.get(exeKey) ?? 0;
    if (now - last < ALERT_COOLDOWN_MS) {
      return;
    }
    this.lastAlertAtByExe.set(exeKey, now);
    this.lastInterceptedAt = new Date(now).toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    });
    this.lastInterceptedMsg = msg;
    this.onInterceptAlert?.(msg);
  }

  /**
   * Builds clean proxy environment variables for spawned clients:
   * - Strips parent Electron Crashpad/Node variables so child Electron apps (Antigravity, Claude, Cursor) never crash on launch!
   * - Uses HTTP CONNECT proxy URL (`http://127.0.0.1:<mixedPort>`) for HTTP_PROXY, HTTPS_PROXY, and ALL_PROXY
   *   so Go gRPC (`language_server_windows_x64.exe`), Python `httpx` (without `socksio`), and Node.js all tunnel cleanly.
   */
  buildInjectedEnv(ports: RuntimePorts, kind?: ProtectedAppItem['kind']): NodeJS.ProcessEnv {
    const cleanBase: NodeJS.ProcessEnv = { ...process.env };
    for (const key of ELECTRON_INTERNAL_ENV_KEYS) {
      delete cleanBase[key];
    }

    const httpProxy = `http://127.0.0.1:${ports.mixedPort}`;
    const allProxy = kind === 'ai-terminal' ? `socks5://127.0.0.1:${ports.socksPort}` : httpProxy;
    const noProxy = 'localhost,127.0.0.1,::1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16';

    return {
      ...cleanBase,
      HTTP_PROXY: httpProxy,
      HTTPS_PROXY: httpProxy,
      ALL_PROXY: allProxy,
      NO_PROXY: noProxy,
      http_proxy: httpProxy,
      https_proxy: httpProxy,
      all_proxy: allProxy,
      no_proxy: noProxy
    };
  }

  /**
   * Builds command-line arguments compatible with both Chromium browsers and VS Code/Electron desktop clients:
   * - Never blocks `localhost` (which desktop apps like Antigravity/Cursor need for their internal language server!)
   * - Disables UDP QUIC on isolated browsers so traffic cannot leak into QuickQ's local UDP TUN virtual NIC.
   */
  buildLaunchArgs(app: ProtectedAppItem, ports: RuntimePorts, snap: TelemetrySnapshot, activeNode: VpnNode | null): string[] {
    const extra = splitArgsString(app.args);
    if (app.kind === 'isolated-browser') {
      const profileDir = path.join(this.userDataDir, 'isolated-profiles', app.id.replace(/[^a-zA-Z0-9_-]/g, '_'));
      fs.mkdirSync(profileDir, { recursive: true });
      return [
        `--user-data-dir=${profileDir}`,
        `--proxy-server=http://127.0.0.1:${ports.mixedPort}`,
        '--proxy-bypass-list=localhost;127.0.0.1;<-loopback>',
        '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost',
        '--disable-quic',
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
        '--proxy-bypass-list=localhost;127.0.0.1;<-loopback>',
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

    this.knownAppIds.add(app.id);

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
        message: `当前连接的是受限地区节点（${activeNode?.country ?? '香港/受限区'}），为防封号已阻止启动！请切换至美/日/新等支持地区节点。`
      };
    }

    const ports = this.getPorts();
    const exeLower = app.exeName.toLowerCase();
    const isShared = isSharedSystemExecutable(app.exeName, app.kind);

    this.preExistingExemptExes.delete(exeLower);
    this.unprotectedRunningAppIds.delete(app.id);
    this.pausedGuardUntilByExe.delete(exeLower);
    this.recentKillsByExe.delete(exeLower);

    // Cleanly close any old unproxied instance + companion child processes (e.g. language_server)
    // and wait briefly for single-instance lock release before spawning fresh with proxy env
    if (!isShared && !this.authorizedExeNames.has(exeLower)) {
      const killImg = this.deps.killByImageName ?? defaultKillByImageName;
      const killDir = this.deps.killUnderInstallDir ?? defaultKillUnderInstallDir;
      await killImg(app.exeName);
      if (this.deps.killUnderInstallDir || !this.deps.spawnApp) {
        await killDir(path.dirname(app.exePath));
      }
      const settleMs = this.deps.relaunchSettleMs ?? (this.deps.spawnApp ? 0 : 450);
      if (settleMs > 0) {
        await new Promise((r) => setTimeout(r, settleMs));
      }
    }

    if (!isShared) {
      this.authorizedExeNames.set(exeLower, Date.now());
    }

    const args = this.buildLaunchArgs(app, ports, snap, activeNode);
    const env = this.buildInjectedEnv(ports, app.kind);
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
    const killDir = this.deps.killUnderInstallDir ?? defaultKillUnderInstallDir;

    const pids = this.spawnedByAppId.get(app.id);
    if (pids) {
      for (const pid of Array.from(pids)) {
        await killPid(pid);
      }
      pids.clear();
    }

    if (!isSharedSystemExecutable(app.exeName, app.kind)) {
      const exeLower = app.exeName.toLowerCase();
      this.authorizedExeNames.delete(exeLower);
      this.preExistingExemptExes.delete(exeLower);
      await killImg(app.exeName);
      if (this.deps.killUnderInstallDir || !this.deps.spawnApp) {
        await killDir(path.dirname(app.exePath));
      }
    }

    this.runningAppIds.delete(app.id);
    this.unprotectedRunningAppIds.delete(app.id);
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
      const exeLower = app.exeName.toLowerCase();
      // Do not kill an app that the user hasn't handed over to VEIL yet
      if (this.preExistingExemptExes.has(exeLower)) continue;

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
      const msg =
        reason === 'restricted-region'
          ? `检测到切换至受限地区节点，已紧急关闭 ${terminatedCount} 个受保护客户端以防封号`
          : `VPN 隧道已断开，断线急停已自动关闭 ${terminatedCount} 个受保护客户端防止 IP 泄露`;
      this.recordAlertThrottled('__tunnel_lost__', msg);
    }

    this.emitRuntime();
    return terminatedCount;
  }

  /**
   * Single pass of ProcessGuard:
   * - Never ambushes apps that were ALREADY open at the moment the user dragged them into the Vault
   * - Enforces 60s alert cooldown + auto-respawn circuit breaker so notification storms can never happen
   */
  async checkProcessesOnce(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      const apps = this.getApps();
      if (apps.length === 0) {
        if (this.runningAppIds.size > 0 || this.unprotectedRunningAppIds.size > 0) {
          this.runningAppIds.clear();
          this.unprotectedRunningAppIds.clear();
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
        const isNewlyAdded = !this.knownAppIds.has(app.id);
        if (isNewlyAdded) {
          this.knownAppIds.add(app.id);
          if (!isShared && runningExes.has(app.exeName.toLowerCase())) {
            // App was ALREADY running when user added it! Exempt until it closes or user clicks Takeover Relaunch
            this.preExistingExemptExes.add(app.exeName.toLowerCase());
          }
        }

        if (isShared) {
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
        if (SELF_BINARIES.has(exeLower)) continue;

        const isProcessPresent = runningExes.has(exeLower);
        const authTime = this.authorizedExeNames.get(exeLower);

        if (!isProcessPresent) {
          if (this.preExistingExemptExes.delete(exeLower)) {
            changed = true;
          }
          if (this.unprotectedRunningAppIds.delete(app.id)) {
            changed = true;
          }
          if (authTime && Date.now() - authTime > 5000) {
            this.authorizedExeNames.delete(exeLower);
          }
          if (this.runningAppIds.delete(app.id)) {
            changed = true;
          }
          continue;
        }

        // If this process was already running before the user dragged it in, mark it as unprotected-running without killing
        if (this.preExistingExemptExes.has(exeLower)) {
          if (!this.unprotectedRunningAppIds.has(app.id)) {
            this.unprotectedRunningAppIds.add(app.id);
            changed = true;
          }
          continue;
        }

        const pausedUntil = this.pausedGuardUntilByExe.get(exeLower) ?? 0;
        if (Date.now() < pausedUntil) {
          if (!this.unprotectedRunningAppIds.has(app.id)) {
            this.unprotectedRunningAppIds.add(app.id);
            changed = true;
          }
          continue;
        }

        const restrictedNow = app.blockRestrictedRegions && isRestrictedAiNode(activeNode);
        const unauthorizedInIsolated = takeoverMode === 'isolated' && !authTime;
        const unauthorizedOutsideVault = !authTime;

        if (app.guardWhenLocked && (!tunnelSafe || restrictedNow || unauthorizedInIsolated || unauthorizedOutsideVault)) {
          const now = Date.now();
          const prevKills = (this.recentKillsByExe.get(exeLower) ?? []).filter((t) => now - t < RESPAWN_WINDOW_MS);
          prevKills.push(now);
          this.recentKillsByExe.set(exeLower, prevKills);

          // Circuit breaker: if a background service respawns the process >2 times in 15s, pause guard 60s instead of looping
          if (prevKills.length >= 3) {
            this.pausedGuardUntilByExe.set(exeLower, now + ALERT_COOLDOWN_MS);
            this.unprotectedRunningAppIds.add(app.id);
            changed = true;
            this.recordAlertThrottled(
              exeLower,
              `检测到「${app.name}」含后台自重启服务，已暂停拦截 60 秒；请点击卡片上「🔄 重启并切入加密通道」直接接管`
            );
            continue;
          }

          await killImg(app.exeName);
          this.authorizedExeNames.delete(exeLower);
          this.runningAppIds.delete(app.id);
          changed = true;

          const msg = !tunnelSafe
            ? `已在后台静默阻止「${app.name}」未加密裸开：请从 VEIL 应用保险箱内点击启动`
            : restrictedNow
            ? `已阻止「${app.name}」在受限节点（${activeNode?.country ?? 'HK'}）下运行，请切换至美/日/新节点`
            : `已阻止外部直接打开「${app.name}」：请从 VEIL「应用保险箱」内点击启动以走独立加密通道`;
          this.recordAlertThrottled(exeLower, msg);
        } else {
          this.unprotectedRunningAppIds.delete(app.id);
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
    }, 2200);
  }

  async shutdown(): Promise<void> {
    if (this.guardTimer) {
      clearInterval(this.guardTimer);
      this.guardTimer = null;
    }
    await this.handleTunnelLost('shutdown');
  }
}

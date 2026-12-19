import React, { useEffect, useState } from 'react';
import {
  AppVaultRuntimeState,
  ProtectedAppCandidate,
  ProtectedAppItem,
  TakeoverMode,
  TunnelStatus,
  VpnNode
} from '../types';

interface AppVaultViewProps {
  apps: ProtectedAppItem[];
  nodes: VpnNode[];
  status: TunnelStatus;
  takeoverMode: TakeoverMode;
  mixedPort: number;
  activeIp: string;
  runtime: AppVaultRuntimeState;
  launchingAppId: string | null;
  onChangeTakeover: (mode: TakeoverMode) => void;
  onAddApp: (app: Omit<ProtectedAppItem, 'id'>) => void;
  onUpdateApp: (id: string, patch: Partial<ProtectedAppItem>) => void;
  onRemoveApp: (id: string) => void;
  onLaunchApp: (id: string) => void;
  onStopApp: (id: string) => void;
  onOpenImport: () => void;
}

const RESTRICTED_CODES = new Set(['HK', 'MO', 'CN', 'RU', 'BY', 'IR', 'KP']);
function isNodeRestricted(n: VpnNode): boolean {
  if (RESTRICTED_CODES.has(n.code.toUpperCase())) return true;
  return /香港|hong\s*kong|\bhk\b|澳门|macau|macao|中国大陆|俄罗斯|russia/i.test(`${n.country} ${n.city}`);
}

export const AppVaultView: React.FC<AppVaultViewProps> = ({
  apps,
  nodes,
  status,
  takeoverMode,
  mixedPort,
  activeIp,
  runtime,
  launchingAppId,
  onChangeTakeover,
  onAddApp,
  onUpdateApp,
  onRemoveApp,
  onLaunchApp,
  onStopApp,
  onOpenImport
}) => {
  const [candidates, setCandidates] = useState<ProtectedAppCandidate[]>([]);
  const [customUrl, setCustomUrl] = useState('https://claude.ai');

  useEffect(() => {
    if (!window.veilAPI) return;
    void window.veilAPI.scanProtectedAppCandidates().then((list) => setCandidates(list));
  }, []);

  const safeNodes = nodes.filter((n) => !isNodeRestricted(n));

  const handlePickExe = async () => {
    if (!window.veilAPI) return;
    const picked = await window.veilAPI.pickProtectedAppExe();
    if (!picked) return;
    const isBrowser = /^(chrome|msedge|brave|firefox|arc)\.exe$/i.test(picked.exeName);
    const isShell = /^(powershell|pwsh|cmd|wt)\.exe$/i.test(picked.exeName);
    const defaultSafeNode = safeNodes[0]?.id ?? null;

    onAddApp({
      name: picked.name,
      exePath: picked.exePath,
      exeName: picked.exeName,
      kind: isBrowser ? 'isolated-browser' : isShell ? 'ai-terminal' : 'electron-client',
      targetUrl: isBrowser ? customUrl.trim() || 'https://claude.ai' : undefined,
      pinnedNodeId: defaultSafeNode,
      blockRestrictedRegions: true,
      guardWhenLocked: !isBrowser && !isShell,
      killOnDisconnect: true
    });
  };

  const handleAddCandidate = (c: ProtectedAppCandidate) => {
    const defaultSafeNode = safeNodes[0]?.id ?? null;
    const isShared = c.kind === 'isolated-browser' || c.kind === 'ai-terminal';
    onAddApp({
      name: c.name,
      exePath: c.exePath,
      exeName: c.exeName,
      kind: c.kind,
      targetUrl: c.kind === 'isolated-browser' ? customUrl.trim() || c.targetUrl || 'https://claude.ai' : undefined,
      pinnedNodeId: defaultSafeNode,
      blockRestrictedRegions: true,
      guardWhenLocked: !isShared,
      killOnDisconnect: true
    });
  };

  return (
    <main className="flex flex-col gap-3.5">
      {/* Dual-VPN Coexistence & Isolation Banner */}
      <section className="glass-surface spotlight-card rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="relative z-10 flex items-start gap-3">
          <div
            className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 font-mono text-sm font-bold"
            style={{
              background: takeoverMode === 'isolated' ? 'var(--success)' : 'var(--primary)',
              color: '#081018'
            }}
          >
            🛡️
          </div>
          <div>
            <div className="text-[14px] font-semibold flex flex-wrap items-center gap-2">
              <span>受保护应用保险箱 · 不开 VPN 禁止打开客户端</span>
              <span className="px-2 py-0.5 rounded-md text-[11px] font-mono glass-well text-[var(--muted-foreground)]">
                {takeoverMode === 'isolated'
                  ? `双 VPN 共存隔离模式 (127.0.0.1:${mixedPort})`
                  : takeoverMode === 'tun'
                  ? '全局 TUN 网卡模式'
                  : `系统代理模式 (127.0.0.1:${mixedPort})`}
              </span>
            </div>
            <p className="text-xs text-[var(--muted-foreground)] mt-1 leading-relaxed">
              {takeoverMode === 'isolated'
                ? '当前已开启「仅应用仓隔离模式」：VEIL 不修改 Windows 系统代理、也不抢网卡，与你本机正在运行的其他日常 VPN 100% 零冲突；只有从下方保险箱启动的客户端会独占走 VEIL 的固定安全节点。'
                : '如果你电脑上同时开着另一个日常 VPN（如香港节点），建议切换至「仅应用仓 (双VPN共存)」模式，避免两个 VPN 互抢系统代理导致 Claude 出口 IP 跳变封号。'}
            </p>
          </div>
        </div>

        <div className="relative z-10 flex items-center gap-2 shrink-0">
          {takeoverMode !== 'isolated' ? (
            <button
              type="button"
              onClick={() => onChangeTakeover('isolated')}
              className="px-3.5 py-2 rounded-xl bg-[var(--primary)] text-[var(--primary-foreground)] text-xs font-semibold hover:opacity-90 transition cursor-pointer"
            >
              切换为「仅应用仓 (双VPN共存)」
            </button>
          ) : (
            <span className="px-3 py-1.5 rounded-xl glass-well text-xs font-semibold" style={{ color: 'var(--success)' }}>
              ✓ 双 VPN 零冲突隔离中
            </span>
          )}
        </div>
      </section>

      {/* Live Guard Interception Alert */}
      {runtime.lastInterceptedMsg && (
        <div className="glass-surface rounded-2xl px-4 py-3 border-[var(--warning)] flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2.5">
            <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: 'var(--warning)' }} />
            <div>
              <span className="font-semibold text-[var(--warning)]">
                保险箱守卫拦截记录 {runtime.lastInterceptedAt ? `(${runtime.lastInterceptedAt})` : ''}：
              </span>
              <span className="text-[var(--foreground)] ml-1">{runtime.lastInterceptedMsg}</span>
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 items-start">
        {/* Left: Add Client / Anti-Ban Browser Sandbox */}
        <section className="lg:col-span-5 glass-surface spotlight-card rounded-2xl p-5 flex flex-col gap-4">
          <div className="relative z-10">
            <h2 className="text-[15px] font-semibold tracking-tight">放入保险箱 · 添加受保护客户端</h2>
            <p className="text-xs text-[var(--muted-foreground)] mt-0.5">
              支持添加本地 `.exe` 客户端，或创建与旧封号痕迹完全隔离的纯净浏览器沙盒
            </p>
          </div>

          <button
            type="button"
            onClick={() => void handlePickExe()}
            className="relative z-10 w-full py-2.5 px-4 rounded-xl bg-[var(--primary)] text-[var(--primary-foreground)] text-xs font-semibold hover:opacity-90 transition cursor-pointer flex items-center justify-center gap-2"
          >
            <span>📁 浏览电脑选择客户端程序 (.exe)</span>
          </button>

          <div className="relative z-10 flex flex-col gap-1.5">
            <label className="text-[11.5px] text-[var(--muted-foreground)]">
              浏览器沙盒默认打开网址（针对下方独立防封浏览器）：
            </label>
            <input
              type="url"
              value={customUrl}
              onChange={(e) => setCustomUrl(e.target.value)}
              placeholder="https://claude.ai"
              className="w-full px-3 py-1.5 rounded-xl text-xs font-mono glass-well text-[var(--foreground)] outline-none"
            />
          </div>

          <div className="relative z-10 flex flex-col gap-2.5">
            <div className="text-xs font-semibold text-[var(--muted-foreground)]">本机智能识别与防封预设：</div>
            {candidates.map((c) => {
              const alreadyAdded = apps.some((a) => a.exePath.toLowerCase() === c.exePath.toLowerCase() && a.kind === c.kind);
              return (
                <div key={`${c.kind}-${c.exePath}`} className="p-3 rounded-xl glass-well flex items-start justify-between gap-2.5">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold truncate">{c.name}</div>
                    <div className="text-[11px] font-mono text-[var(--muted-foreground)] truncate mt-0.5">{c.exeName}</div>
                    <p className="text-[11.5px] text-[var(--muted-foreground)] mt-1 leading-relaxed">{c.desc}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleAddCandidate(c)}
                    className="px-2.5 py-1.5 rounded-lg glass-surface text-xs font-semibold text-[var(--foreground)] hover:opacity-90 shrink-0 cursor-pointer"
                  >
                    {alreadyAdded ? '+ 再加一个' : '+ 放入保险箱'}
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        {/* Right: Managed Protected Apps Vault */}
        <section className="lg:col-span-7 glass-surface spotlight-card rounded-2xl p-5 flex flex-col gap-4">
          <div className="relative z-10 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[15px] font-semibold tracking-tight">已锁定在 VPN 内的客户端 ({apps.length})</h2>
              <p className="text-xs text-[var(--muted-foreground)] mt-0.5">
                {status === 'connected'
                  ? `当前隧道已就绪（出口 ${activeIp} · 端口 :${mixedPort}），点击下方「安全启动」即可运行`
                  : '当前未连接隧道：直接点击「安全连接并启动」，VEIL 会先自动拨号验证后再打开客户端'}
              </p>
            </div>
            {nodes.length === 0 && (
              <button
                type="button"
                onClick={onOpenImport}
                className="px-3 py-1.5 rounded-xl bg-[var(--warning)] text-slate-950 text-xs font-semibold cursor-pointer"
              >
                + 先导入安全节点
              </button>
            )}
          </div>

          {apps.length === 0 ? (
            <div className="relative z-10 py-14 flex flex-col items-center justify-center text-center gap-2.5 glass-well rounded-2xl p-6">
              <div className="text-2xl">🔐</div>
              <div className="text-sm font-semibold">保险箱还是空的</div>
              <p className="text-xs text-[var(--muted-foreground)] max-w-md leading-relaxed">
                从左侧点击「+ 放入保险箱」添加 <strong>Claude 桌面客户端</strong>、<strong>Edge/Chrome 独立防封沙盒</strong>（彻底隔离旧被封账号的残留 Cookie 且禁止 WebRTC 漏 IP）或 <strong>Claude Code 加密终端</strong>。
              </p>
            </div>
          ) : (
            <div className="relative z-10 flex flex-col gap-3">
              {apps.map((app) => {
                const isRunning = runtime.runningAppIds.includes(app.id);
                const isLaunching = launchingAppId === app.id;
                const isShared = app.kind === 'isolated-browser' || app.kind === 'ai-terminal';

                return (
                  <div key={app.id} className="p-4 rounded-2xl glass-well flex flex-col gap-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[13.5px] font-semibold">{app.name}</span>
                          <span
                            className="px-2 py-0.5 rounded-full text-[11px] font-medium glass-surface"
                            style={{ color: isRunning ? 'var(--success)' : 'var(--muted-foreground)' }}
                          >
                            {isRunning
                              ? '● 加密保护运行中'
                              : isShared
                              ? '独立沙盒待命'
                              : app.guardWhenLocked
                              ? '🔒 已锁定（外部双击禁止打开）'
                              : '待启动'}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono text-[var(--muted-foreground)] truncate mt-1">
                          {app.exePath} {app.targetUrl ? `→ ${app.targetUrl}` : ''}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => onRemoveApp(app.id)}
                        title="移出保险箱"
                        className="px-2 py-1 rounded-lg text-xs text-[var(--muted-foreground)] hover:text-[var(--error)] cursor-pointer"
                      >
                        移除 ✕
                      </button>
                    </div>

                    {/* Pinned Safe Node Selector */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border)] text-xs">
                      <span className="text-[var(--muted-foreground)]">绑定专属固定线路（防频繁跳国家）：</span>
                      <select
                        value={app.pinnedNodeId ?? ''}
                        onChange={(e) => onUpdateApp(app.id, { pinnedNodeId: e.target.value || null })}
                        className="bg-[var(--card)] text-[var(--foreground)] border border-[var(--border)] rounded-lg px-2.5 py-1 text-xs outline-none cursor-pointer max-w-[260px]"
                      >
                        <option value="">自动选用最低延迟非受限节点</option>
                        {nodes.map((n) => {
                          const restricted = isNodeRestricted(n);
                          return (
                            <option
                              key={n.id}
                              value={n.id}
                              disabled={app.blockRestrictedRegions && restricted}
                            >
                              {n.code} {n.country} · {n.city} {restricted ? '⚠️ [受限地区]' : `(${n.ping < 0 ? '超时' : `${n.ping}ms`})`}
                            </option>
                          );
                        })}
                      </select>
                    </div>

                    {/* 3 Protection Switches */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                      {!isShared ? (
                        <button
                          type="button"
                          onClick={() => onUpdateApp(app.id, { guardWhenLocked: !app.guardWhenLocked })}
                          className={`p-2 rounded-xl text-left transition cursor-pointer flex items-center justify-between ${
                            app.guardWhenLocked ? 'glass-surface font-semibold' : 'border border-[var(--border)] opacity-65'
                          }`}
                        >
                          <span>未连 VPN 禁开</span>
                          <span style={{ color: app.guardWhenLocked ? 'var(--success)' : 'var(--muted-foreground)' }}>
                            {app.guardWhenLocked ? '开启' : '关闭'}
                          </span>
                        </button>
                      ) : (
                        <div className="p-2 rounded-xl glass-surface text-[11px] text-[var(--muted-foreground)] flex items-center justify-between">
                          <span>纯净 Cookie / 防 WebRTC</span>
                          <span style={{ color: 'var(--success)' }} className="font-semibold">内置生效</span>
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() => onUpdateApp(app.id, { killOnDisconnect: !app.killOnDisconnect })}
                        className={`p-2 rounded-xl text-left transition cursor-pointer flex items-center justify-between ${
                          app.killOnDisconnect ? 'glass-surface font-semibold' : 'border border-[var(--border)] opacity-65'
                        }`}
                      >
                        <span>VPN 断线急停</span>
                        <span style={{ color: app.killOnDisconnect ? 'var(--success)' : 'var(--muted-foreground)' }}>
                          {app.killOnDisconnect ? '开启' : '关闭'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onUpdateApp(app.id, { blockRestrictedRegions: !app.blockRestrictedRegions })}
                        className={`p-2 rounded-xl text-left transition cursor-pointer flex items-center justify-between ${
                          app.blockRestrictedRegions ? 'glass-surface font-semibold' : 'border border-[var(--border)] opacity-65'
                        }`}
                      >
                        <span>拦截香港等受限区</span>
                        <span style={{ color: app.blockRestrictedRegions ? 'var(--success)' : 'var(--muted-foreground)' }}>
                          {app.blockRestrictedRegions ? '开启' : '关闭'}
                        </span>
                      </button>
                    </div>

                    {/* Launch / Emergency Stop Controls */}
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={isLaunching}
                        onClick={() => onLaunchApp(app.id)}
                        className="flex-1 py-2 rounded-xl bg-[var(--primary)] text-[var(--primary-foreground)] text-xs font-semibold hover:opacity-90 disabled:opacity-50 transition cursor-pointer"
                      >
                        {isLaunching
                          ? '正在校验加密出口并启动...'
                          : isRunning
                          ? isShared
                            ? '🚀 再开一个加密窗口'
                            : '🚀 重新唤起客户端'
                          : status === 'connected'
                          ? '🚀 经 VEIL 加密通道启动'
                          : '🚀 自动连 VPN 并安全启动'}
                      </button>

                      {isRunning && (
                        <button
                          type="button"
                          onClick={() => onStopApp(app.id)}
                          className="px-4 py-2 rounded-xl bg-[var(--error)] text-white text-xs font-semibold hover:opacity-90 transition cursor-pointer shrink-0"
                        >
                          ⏹ 紧急关闭
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </main>
  );
};

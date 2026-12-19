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
  isAdmin: boolean;
  onChangeTakeover: (mode: TakeoverMode) => void;
  onAddApp: (app: Omit<ProtectedAppItem, 'id'>) => void;
  onDroppedFiles: (files: File[]) => Promise<void>;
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
  isAdmin,
  onChangeTakeover,
  onAddApp,
  onDroppedFiles,
  onUpdateApp,
  onRemoveApp,
  onLaunchApp,
  onStopApp,
  onOpenImport
}) => {
  const [candidates, setCandidates] = useState<ProtectedAppCandidate[]>([]);
  const [customUrl, setCustomUrl] = useState('https://claude.ai');
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [resolvingDrop, setResolvingDrop] = useState(false);

  useEffect(() => {
    if (!window.veilAPI) return;
    void window.veilAPI.scanProtectedAppCandidates().then((list) => setCandidates(list));
  }, []);

  const safeNodes = nodes.filter((n) => !isNodeRestricted(n));

  const handleFallbackBrowse = async () => {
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

  const handleDropEvent = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    setResolvingDrop(true);
    try {
      await onDroppedFiles(files);
    } finally {
      setResolvingDrop(false);
    }
  };

  return (
    <main
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!isDraggingOver) setIsDraggingOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) {
          setIsDraggingOver(false);
        }
      }}
      onDrop={(e) => void handleDropEvent(e)}
      className="flex flex-col gap-3"
    >
      {/* Dual-VPN Coexistence & Isolation Banner */}
      <section className="glass-surface spotlight-card rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="relative z-10 flex items-start gap-3">
          <div
            className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 font-mono text-sm font-bold"
            style={{
              background: takeoverMode === 'isolated' ? 'var(--success)' : 'var(--primary)',
              color: '#081018'
            }}
          >
            🛡️
          </div>
          <div>
            <div className="text-[13.5px] font-semibold flex flex-wrap items-center gap-2">
              <span>受保护应用保险箱 · 不开 VPN 禁止打开客户端</span>
              <span className="px-2 py-0.5 rounded-md text-[11px] font-mono glass-well text-[var(--muted-foreground)]">
                {takeoverMode === 'isolated'
                  ? `双 VPN 共存隔离模式 (127.0.0.1:${mixedPort})`
                  : takeoverMode === 'tun'
                  ? '全局 TUN 网卡模式'
                  : `系统代理模式 (127.0.0.1:${mixedPort})`}
              </span>
            </div>
            <p className="text-xs text-[var(--muted-foreground)] mt-0.5 leading-relaxed">
              {takeoverMode === 'isolated'
                ? '已开启「仅应用仓隔离模式」：不修改 Windows 系统代理、不抢网卡，与本机其他日常 VPN 零冲突；仅保险箱客户端独占走 VEIL 安全节点。'
                : '若电脑同时开着另一个日常 VPN（如香港节点），建议切换至「仅应用仓 (双VPN共存)」模式，防止系统代理被互抢导致 Claude 封号。'}
            </p>
          </div>
        </div>

        <div className="relative z-10 flex items-center gap-2 shrink-0">
          {takeoverMode !== 'isolated' ? (
            <button
              type="button"
              onClick={() => onChangeTakeover('isolated')}
              className="px-3.5 py-1.5 rounded-xl bg-[var(--primary)] text-[var(--primary-foreground)] text-xs font-semibold hover:opacity-90 transition cursor-pointer"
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
        <div className="glass-surface rounded-2xl px-4 py-2.5 border-[var(--warning)] flex flex-wrap items-center justify-between gap-2 text-xs">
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

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
        {/* Left: Drag & Drop Zone + Smart Anti-Ban Presets */}
        <section className="lg:col-span-5 glass-surface spotlight-card rounded-2xl p-4 flex flex-col gap-3.5">
          <div className="relative z-10">
            <h2 className="text-[14.5px] font-semibold tracking-tight">拖拽添加客户端至保险箱</h2>
            <p className="text-xs text-[var(--muted-foreground)] mt-0.5">
              直接把桌面上的软件图标（快捷方式 `.lnk`）或 `.exe` 拖进来即可锁定保护
            </p>
          </div>

          {/* Drag-and-Drop Target Zone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (!isDraggingOver) setIsDraggingOver(true);
            }}
            onDragLeave={(e) => {
              e.stopPropagation();
              setIsDraggingOver(false);
            }}
            onDrop={(e) => void handleDropEvent(e)}
            className="relative z-10 rounded-2xl p-5 border-2 border-dashed transition-all flex flex-col items-center justify-center text-center gap-2 select-none"
            style={{
              borderColor: isDraggingOver ? 'var(--primary)' : 'var(--border)',
              background: isDraggingOver
                ? 'color-mix(in srgb, var(--primary) 14%, transparent)'
                : 'color-mix(in srgb, var(--card) 55%, transparent)',
              transform: isDraggingOver ? 'scale(1.01)' : 'scale(1)'
            }}
          >
            <div
              className="w-11 h-11 rounded-2xl glass-surface flex items-center justify-center text-xl shadow-sm"
              style={{ color: isDraggingOver ? 'var(--primary)' : 'var(--foreground)' }}
            >
              {resolvingDrop ? '⏳' : isDraggingOver ? '📥' : '🧲'}
            </div>
            <div className="text-[13px] font-semibold">
              {resolvingDrop
                ? '正在解析客户端路径并锁入保险箱...'
                : isDraggingOver
                ? '松开鼠标，立即将该客户端锁入 VEIL 保险箱'
                : '把桌面客户端图标直接拖到这里'}
            </div>
            <p className="text-[11.5px] text-[var(--muted-foreground)] leading-relaxed max-w-xs">
              支持直接拖入 <strong>桌面快捷方式 (.lnk)</strong> 或 <strong>程序本体 (.exe)</strong>，自动解析真实启动进程并启用防裸连守卫
            </p>
            {isAdmin && (
              <button
                type="button"
                onClick={() => void handleFallbackBrowse()}
                className="mt-0.5 text-[11px] text-[var(--link)] hover:underline cursor-pointer"
              >
                当前为管理员模式：若系统限制从桌面拖入，点此快速添加
              </button>
            )}
          </div>

          <div className="relative z-10 flex flex-col gap-1">
            <label className="text-[11.5px] text-[var(--muted-foreground)]">
              浏览器独立防封沙盒默认网址：
            </label>
            <input
              type="url"
              value={customUrl}
              onChange={(e) => setCustomUrl(e.target.value)}
              placeholder="https://claude.ai"
              className="w-full px-3 py-1.5 rounded-xl text-xs font-mono glass-well text-[var(--foreground)] outline-none"
            />
          </div>

          <div className="relative z-10 flex flex-col gap-2">
            <div className="text-xs font-semibold text-[var(--muted-foreground)]">本机免拖拽一键添加预设：</div>
            {candidates.map((c) => {
              const alreadyAdded = apps.some((a) => a.exePath.toLowerCase() === c.exePath.toLowerCase() && a.kind === c.kind);
              return (
                <div key={`${c.kind}-${c.exePath}`} className="p-2.5 rounded-xl glass-well flex items-start justify-between gap-2.5">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold truncate">{c.name}</div>
                    <p className="text-[11px] text-[var(--muted-foreground)] mt-0.5 leading-relaxed">{c.desc}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleAddCandidate(c)}
                    className="px-2.5 py-1 rounded-lg glass-surface text-xs font-semibold text-[var(--foreground)] hover:opacity-90 shrink-0 cursor-pointer"
                  >
                    {alreadyAdded ? '+ 再加' : '+ 添加'}
                  </button>
                </div>
              );
            })}
          </div>
        </section>

        {/* Right: Managed Protected Apps Vault */}
        <section className="lg:col-span-7 glass-surface spotlight-card rounded-2xl p-4 flex flex-col gap-3.5">
          <div className="relative z-10 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[14.5px] font-semibold tracking-tight">已锁定在 VPN 内的客户端 ({apps.length})</h2>
              <p className="text-xs text-[var(--muted-foreground)] mt-0.5">
                {status === 'connected'
                  ? `隧道已就绪（出口 ${activeIp} · 端口 :${mixedPort}），点击下方按钮即可经专属通道启动`
                  : '当前未连接隧道：直接点「自动连 VPN 并安全启动」，VEIL 会先拨号验通后再打开客户端'}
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
              <div className="text-sm font-semibold">直接把桌面上的软件图标拖进来即可</div>
              <p className="text-xs text-[var(--muted-foreground)] max-w-md leading-relaxed">
                把 <strong>Claude</strong> 等客户端图标从桌面拖入本窗口，或从左侧一键添加 <strong>Edge/Chrome 独立防封沙盒</strong>（彻底隔离旧封号 Cookie 且禁止 WebRTC 漏 IP）。
              </p>
            </div>
          ) : (
            <div className="relative z-10 flex flex-col gap-2.5">
              {apps.map((app) => {
                const isRunning = runtime.runningAppIds.includes(app.id);
                const isLaunching = launchingAppId === app.id;
                const isShared = app.kind === 'isolated-browser' || app.kind === 'ai-terminal';

                return (
                  <div key={app.id} className="p-3.5 rounded-2xl glass-well flex flex-col gap-2.5">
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
                        <div className="text-[11px] font-mono text-[var(--muted-foreground)] truncate mt-0.5">
                          {app.exePath} {app.targetUrl ? `→ ${app.targetUrl}` : ''}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => onRemoveApp(app.id)}
                        title="移出保险箱"
                        className="px-2 py-0.5 rounded-lg text-xs text-[var(--muted-foreground)] hover:text-[var(--error)] cursor-pointer"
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
                    <div className="flex items-center gap-2 pt-0.5">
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

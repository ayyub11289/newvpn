import React, { useEffect, useRef, useState } from 'react';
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
  const [desktopShortcuts, setDesktopShortcuts] = useState<ProtectedAppCandidate[]>([]);
  const [customUrl, setCustomUrl] = useState('https://claude.ai');
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const dragDepthRef = useRef(0);

  useEffect(() => {
    if (!window.veilAPI) return;
    void window.veilAPI.scanProtectedAppCandidates().then((list) => setCandidates(list));
    void window.veilAPI.scanDesktopShortcuts().then((list) => setDesktopShortcuts(list));
  }, []);

  // Reset drag highlight whenever a drop finishes globally
  useEffect(() => {
    const resetDrag = () => {
      dragDepthRef.current = 0;
      setIsDraggingOver(false);
    };
    window.addEventListener('drop', resetDrag);
    window.addEventListener('dragend', resetDrag);
    return () => {
      window.removeEventListener('drop', resetDrag);
      window.removeEventListener('dragend', resetDrag);
    };
  }, []);

  const safeNodes = nodes.filter((n) => !isNodeRestricted(n));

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
    <main
      onDragEnter={(e) => {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        dragDepthRef.current++;
        setIsDraggingOver(true);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={() => {
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setIsDraggingOver(false);
      }}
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
              <span>受保护应用保险箱 · 双 VPN 独立分流与防裸连守卫</span>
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
                ? '已开启「仅应用仓隔离模式」：不修改 Windows 系统代理、不抢网卡，与快连 (QuickQ) 等其他日常 VPN 零冲突；仅从下方启动的软件走 VEIL 安全节点。'
                : '检测到本机同时开有其他日常 VPN（如快连）时，建议点击右侧切换至「仅应用仓 (双VPN共存)」模式，确保反重力 / Claude 独占走你的日本节点。'}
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

      {/* Quiet In-App Guard Record (Zero OS Bottom-Right Popup Spam!) */}
      {runtime.lastInterceptedMsg && (
        <div className="glass-surface rounded-2xl px-4 py-2.5 border-[var(--warning)] flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2.5">
            <span className="w-2 h-2 rounded-full shrink-0" style={{ background: 'var(--warning)' }} />
            <div>
              <span className="font-semibold text-[var(--warning)]">
                保险箱安静守护记录 {runtime.lastInterceptedAt ? `(${runtime.lastInterceptedAt})` : ''}：
              </span>
              <span className="text-[var(--foreground)] ml-1">{runtime.lastInterceptedMsg}</span>
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
        {/* Left: Native Drag & Drop Zone + 1-Click Desktop Icon Chips + Browser Sandboxes */}
        <section className="lg:col-span-5 glass-surface spotlight-card rounded-2xl p-4 flex flex-col gap-3">
          <div className="relative z-10">
            <h2 className="text-[14.5px] font-semibold tracking-tight">拖入桌面图标 · 或一键点选桌面应用</h2>
            <p className="text-xs text-[var(--muted-foreground)] mt-0.5">
              拖入快捷方式 (`.lnk`) 或直接点击下方识别到的桌面图标即可秒加，无需翻找文件夹
            </p>
          </div>

          {/* Anti-Flicker Native Drag-and-Drop Zone */}
          <div
            className="relative z-10 rounded-2xl p-4 border-2 border-dashed transition-all flex flex-col items-center justify-center text-center gap-1.5 select-none"
            style={{
              borderColor: isDraggingOver ? 'var(--primary)' : 'var(--border)',
              background: isDraggingOver
                ? 'color-mix(in srgb, var(--primary) 16%, transparent)'
                : 'color-mix(in srgb, var(--card) 55%, transparent)'
            }}
          >
            <div className="pointer-events-none w-10 h-10 rounded-2xl glass-surface flex items-center justify-center text-lg shadow-sm">
              {isDraggingOver ? '📥' : '🧲'}
            </div>
            <div className="pointer-events-none text-[13px] font-semibold">
              {isDraggingOver ? '松开鼠标，立即将该客户端锁入 VEIL 保险箱' : '把桌面客户端图标直接拖到这里'}
            </div>
            <p className="pointer-events-none text-[11.5px] text-[var(--muted-foreground)] leading-relaxed max-w-xs">
              原生路径捕获已启用：直接拖入桌面图标即可自动解析真实进程
            </p>
          </div>

          {/* Zero-Folder Desktop Shortcuts 1-Click Bar */}
          {desktopShortcuts.length > 0 && (
            <div className="relative z-10 flex flex-col gap-1.5">
              <div className="text-xs font-semibold text-[var(--muted-foreground)]">
                桌面快捷方式（点一下直接放入保险箱）：
              </div>
              <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto pr-0.5">
                {desktopShortcuts.map((item) => {
                  const exists = apps.some((a) => a.exePath.toLowerCase() === item.exePath.toLowerCase());
                  return (
                    <button
                      key={item.exePath}
                      type="button"
                      disabled={exists}
                      onClick={() => handleAddCandidate(item)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-medium transition flex items-center gap-1 ${
                        exists
                          ? 'glass-well opacity-45 cursor-default text-[var(--muted-foreground)]'
                          : 'glass-surface hover:opacity-90 cursor-pointer text-[var(--foreground)]'
                      }`}
                      title={item.exePath}
                    >
                      <span>{exists ? '✓' : '+'}</span>
                      <span className="truncate max-w-[140px]">{item.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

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
            <div className="text-xs font-semibold text-[var(--muted-foreground)]">AI 客户端与纯净沙盒预设：</div>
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
                  : '当前未连接隧道：直接点「自动连 VPN 并安全启动」，VEIL 会自动切好隔离模式并连上安全节点'}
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
              <div className="text-sm font-semibold">拖入桌面图标，或点击左侧「+ Antigravity / + 沙盒」一键添加</div>
              <p className="text-xs text-[var(--muted-foreground)] max-w-md leading-relaxed">
                放入保险箱后点击启动，会自动剥离旧进程残留并强制主程序与后台服务走你的日本独享节点，不再受快连香港线路干扰。
              </p>
            </div>
          ) : (
            <div className="relative z-10 flex flex-col gap-2.5">
              {apps.map((app) => {
                const isRunning = runtime.runningAppIds.includes(app.id);
                const isUnprotectedRunning = runtime.unprotectedRunningAppIds?.includes(app.id) ?? false;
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
                            style={{
                              color: isUnprotectedRunning
                                ? 'var(--warning)'
                                : isRunning
                                ? 'var(--success)'
                                : 'var(--muted-foreground)'
                            }}
                          >
                            {isUnprotectedRunning
                              ? '⚠️ 当前正在外部裸连运行（点下方按钮重启接管）'
                              : isRunning
                              ? '● 加密保护运行中'
                              : isShared
                              ? '独立沙盒待命'
                              : app.guardWhenLocked
                              ? '🔒 已锁定（外部双击静默阻止）'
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
                        className="bg-[var(--card)] text-[var(--foreground)] border border-[var(--border)] rounded-lg px-2.5 py-1 text-xs outline-none cursor-pointer max-w-[265px]"
                      >
                        <option value="">自动选用最低延迟非受限节点</option>
                        {nodes.map((n) => {
                          const restricted = isNodeRestricted(n);
                          const pingText = n.ping < 0 ? '超时' : n.ping === 0 ? '未测速' : `${n.ping}ms`;
                          return (
                            <option
                              key={n.id}
                              value={n.id}
                              disabled={app.blockRestrictedRegions && restricted}
                            >
                              {n.code} {n.country} · {n.city} {restricted ? '⚠️ [受限地区]' : `(${pingText})`}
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
                          <span>禁 QUIC / 防 WebRTC</span>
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

                    {/* Launch / Takeover / Emergency Stop Controls */}
                    <div className="flex items-center gap-2 pt-0.5">
                      <button
                        type="button"
                        disabled={isLaunching}
                        onClick={() => onLaunchApp(app.id)}
                        className="flex-1 py-2 rounded-xl bg-[var(--primary)] text-[var(--primary-foreground)] text-xs font-semibold hover:opacity-90 disabled:opacity-50 transition cursor-pointer"
                      >
                        {isLaunching
                          ? '正在连通加密出口并接管启动...'
                          : isUnprotectedRunning
                          ? '🔄 重启该软件并切入 VEIL 加密通道'
                          : isRunning
                          ? isShared
                            ? '🚀 再开一个加密窗口'
                            : '🚀 重新经加密通道重启'
                          : status === 'connected'
                          ? '🚀 经 VEIL 加密通道启动'
                          : '🚀 自动连 VPN 并安全启动'}
                      </button>

                      {(isRunning || isUnprotectedRunning) && (
                        <button
                          type="button"
                          onClick={() => onStopApp(app.id)}
                          className="px-4 py-2 rounded-xl bg-[var(--error)] text-white text-xs font-semibold hover:opacity-90 transition cursor-pointer shrink-0"
                        >
                          ⏹ 关闭进程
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

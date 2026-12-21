import React from 'react';
import { CoreCapabilities, RoutingMode, TakeoverMode, TunnelStatus, VpnNode } from '../types';

interface PowerDialProps {
  status: TunnelStatus;
  handshakeStep: number;
  uptimeSeconds: number;
  keyHash: string;
  keyRotateSeconds: number;
  showSessionHash: boolean;
  activeNode: VpnNode | null;
  entryNode: VpnNode | null;
  entryCandidates: VpnNode[];
  effectivePing: number;
  routingMode: RoutingMode;
  takeoverMode: TakeoverMode;
  multiHop: boolean;
  blockedCount: number;
  netShieldRuleCount: number;
  mixedPort: number;
  capabilities: CoreCapabilities;
  lastError?: string;
  onToggleConnect: () => void;
  onChangeRoutingMode: (m: RoutingMode) => void;
  onChangeTakeover: (m: TakeoverMode) => void;
  onToggleMultiHop: () => void;
  onChangeEntryNode: (id: string) => void;
  onOpenNodes: () => void;
  onOpenImport: () => void;
  onOpenDiagnostics: () => void;
  onRelaunchAdmin: () => void;
}

const ROUTING_META: Record<RoutingMode, { label: string; badge: string; hint: string }> = {
  rule: { label: '智能分流', badge: 'RULE · 分流', hint: '国内直连 / 海外加密' },
  global: { label: '全局代理', badge: 'GLOBAL · 全局', hint: '全流量走加密出口' },
  direct: { label: '全局直连', badge: 'DIRECT · 直连', hint: '仅指定进程走代理' }
};

function fmtDuration(sec: number): string {
  const h = String(Math.floor(sec / 3600)).padStart(2, '0');
  const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

function fmtShort(sec: number): string {
  return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
}

export const PowerDial: React.FC<PowerDialProps> = ({
  status,
  handshakeStep,
  uptimeSeconds,
  keyHash,
  keyRotateSeconds,
  showSessionHash,
  activeNode,
  entryNode,
  entryCandidates,
  effectivePing,
  routingMode,
  takeoverMode,
  multiHop,
  blockedCount,
  netShieldRuleCount,
  mixedPort,
  capabilities,
  lastError,
  onToggleConnect,
  onChangeRoutingMode,
  onChangeTakeover,
  onToggleMultiHop,
  onChangeEntryNode,
  onOpenNodes,
  onOpenImport,
  onOpenDiagnostics,
  onRelaunchAdmin
}) => {
  const totalTicks = 60;
  const litCount =
    status === 'connected' ? totalTicks : status === 'connecting' ? Math.floor(((handshakeStep + 1) / 3) * totalTicks) : 0;

  const activeStroke =
    status === 'connected' ? 'var(--success)' : status === 'connecting' ? 'var(--primary)' : 'var(--border)';

  const stepText = [
    '1/3 正在内存编译配置并通过 stdin 校验内核...',
    '2/3 启动本地加密内核并等待端口监听...',
    `3/3 经本地代理实测远端 ${activeNode?.city ?? '节点'} 可达性...`
  ][Math.min(2, handshakeStep)];

  const protoLabel = activeNode ? activeNode.protocolType.toUpperCase() : 'SING-BOX';

  return (
    <section className="lg:col-span-4 flex flex-col gap-2.5">
      {/* Machined Connection Core Card */}
      <div className="glass-surface spotlight-card rounded-2xl p-4 flex flex-col items-center text-center overflow-hidden">
        <div className="relative z-10 w-full flex items-center justify-between text-xs mb-1">
          <span className="font-mono px-2 py-0.5 rounded-lg glass-well text-[var(--muted-foreground)]">
            {protoLabel} · {ROUTING_META[routingMode].badge}
          </span>
          <span className="font-mono tabular-nums text-[var(--muted-foreground)]">
            {status === 'connected' ? fmtDuration(uptimeSeconds) : '--:--:--'}
          </span>
        </div>

        {/* 60-Tick Optical Dial + Convex Power Dome (Compact One-Screen Proportion) */}
        <div className="relative z-10 my-1 flex items-center justify-center w-36 h-36">
          {status === 'connected' && (
            <div
              className="absolute inset-2.5 rounded-full halo-breathing pointer-events-none"
              style={{ background: 'var(--success)', filter: 'blur(14px)' }}
            />
          )}
          <div className="power-bezel absolute inset-2.5 rounded-full pointer-events-none" />

          <svg className="absolute inset-0 w-36 h-36 pointer-events-none" viewBox="0 0 176 176" fill="none">
            {Array.from({ length: totalTicks }).map((_, i) => {
              const rad = (((i / totalTicks) * 360 - 90) * Math.PI) / 180;
              const isMajor = i % 5 === 0;
              const rOuter = 84;
              const rInner = isMajor ? 76.5 : 79.5;
              const isLit = i < litCount;
              return (
                <line
                  key={i}
                  x1={(88 + Math.cos(rad) * rInner).toFixed(1)}
                  y1={(88 + Math.sin(rad) * rInner).toFixed(1)}
                  x2={(88 + Math.cos(rad) * rOuter).toFixed(1)}
                  y2={(88 + Math.sin(rad) * rOuter).toFixed(1)}
                  stroke={isLit ? activeStroke : 'var(--border)'}
                  strokeWidth={isMajor ? 1.8 : 1.1}
                  strokeLinecap="round"
                  opacity={isLit ? (isMajor ? 0.95 : 0.65) : isMajor ? 0.55 : 0.28}
                />
              );
            })}
          </svg>

          <svg
            className={`absolute inset-1.5 w-33 h-33 pointer-events-none transition-opacity ${
              status === 'connecting' ? 'orbit-spin opacity-100' : 'opacity-0'
            }`}
            viewBox="0 0 160 160"
            fill="none"
          >
            <circle cx="80" cy="80" r="74" stroke="var(--primary)" strokeWidth="2.5" strokeDasharray="68 160" strokeLinecap="round" />
          </svg>

          <button
            type="button"
            onClick={activeNode ? onToggleConnect : onOpenImport}
            aria-label="切换 VPN 连接"
            className="power-dome relative z-10 w-23 h-23 rounded-full flex flex-col items-center justify-center gap-1 hover:scale-[1.03] active:scale-[0.97] transition-all cursor-pointer"
          >
            <svg
              className="w-7 h-7 transition-colors"
              style={{
                color:
                  status === 'connected'
                    ? 'var(--success)'
                    : status === 'connecting'
                    ? 'var(--primary)'
                    : 'var(--muted-foreground)'
              }}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M18.36 6.64a9 9 0 1 1-12.73 0" />
              <line x1="12" y1="2" x2="12" y2="12" />
            </svg>
            <span className="text-[12.5px] font-medium tracking-wide text-[var(--muted-foreground)]">
              {!activeNode ? '先导入节点' : status === 'connected' ? '点击断开' : status === 'connecting' ? '取消连接' : '一键连接'}
            </span>
          </button>
        </div>

        <div className="relative z-10 mt-0.5 space-y-1 w-full">
          <h2 className="text-[16.5px] leading-snug font-semibold tracking-tight">
            {!activeNode
              ? '尚未导入节点'
              : status === 'connected'
              ? capabilities.engineMode === 'demo'
                ? '演示沙盒模式（未加密）'
                : multiHop
                ? '双重加密跳板运行中'
                : routingMode === 'direct'
                ? '直连网关运行中'
                : '加密隧道已建立'
              : status === 'connecting'
              ? '正在建立并验证隧道...'
              : '当前网络未加密'}
          </h2>
          <p className="text-[12.5px] leading-relaxed text-[var(--muted-foreground)]">
            {!activeNode
              ? '点击上方按钮或右上角「+ 导入节点」添加你的真实节点'
              : status === 'connected'
              ? capabilities.engineMode === 'demo'
                ? '当前为显式演示沙盒，未转发真实网络流量'
                : multiHop && entryNode
                ? `流量经 ${entryNode.country} 入口中转至 ${activeNode.city}（远端实测可达）`
                : takeoverMode === 'tun'
                ? `虚拟网卡 (Ethernet-Net0) 已接管 · ${ROUTING_META[routingMode].label}`
                : takeoverMode === 'isolated'
                ? `双 VPN 共存隔离端口 127.0.0.1:${mixedPort} 已就绪（仅保护保险箱客户端）`
                : `系统代理 127.0.0.1:${mixedPort} 已接管 · ${ROUTING_META[routingMode].label}`
              : status === 'connecting'
              ? stepText
              : '点击上方机械旋钮即可接管系统网络'}
          </p>
          {status === 'disconnected' && lastError && (
            <div className="mt-2 px-3 py-2.5 rounded-xl border border-[var(--error)]/70 bg-[var(--secondary)]/90 text-left text-[12px] leading-relaxed text-[var(--error)] break-words flex flex-col gap-2">
              <div>连接失败：{lastError}</div>
              {!capabilities.isAdmin && takeoverMode === 'tun' && (
                <div className="flex items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={onRelaunchAdmin}
                    className="px-2.5 py-1 rounded-lg bg-[var(--warning)] text-slate-950 text-[11.5px] font-semibold hover:opacity-90 transition cursor-pointer"
                  >
                    以管理员提权重启 →
                  </button>
                  <button
                    type="button"
                    onClick={() => onChangeTakeover('system-proxy')}
                    className="px-2.5 py-1 rounded-lg glass-surface text-[var(--foreground)] text-[11.5px] font-medium hover:opacity-90 transition cursor-pointer"
                  >
                    切回系统代理
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Ephemeral Key Strip */}
        {showSessionHash && (
          <div className="relative z-10 w-full mt-2.5 px-3 py-1.5 rounded-xl glass-well flex items-center justify-between text-xs font-mono">
            <span className="text-[var(--muted-foreground)]">
              会话指纹 <span className="text-[var(--foreground)] font-medium">{keyHash}</span>
            </span>
            <span className="tabular-nums text-[var(--muted-foreground)]">
              {status === 'connected' ? `轮换 ${fmtShort(keyRotateSeconds)}` : '待机中'}
            </span>
          </div>
        )}

        {/* Active Node Summary */}
        <div className="relative z-10 w-full mt-2.5 pt-2.5 border-t border-[var(--card-border)] flex flex-col gap-1.5 text-left">
          <div className="flex items-center justify-between">
            <span className="text-[11.5px] font-medium tracking-wide text-[var(--muted-foreground)]">当前出口节点</span>
            <button
              type="button"
              onClick={activeNode ? onOpenNodes : onOpenImport}
              className="text-xs font-medium text-[var(--link)] hover:underline cursor-pointer"
            >
              {activeNode ? '全部节点 →' : '+ 导入节点 →'}
            </button>
          </div>
          {activeNode ? (
            <div className="p-2.5 rounded-xl glass-well flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="w-8 h-8 rounded-lg glass-surface font-mono text-xs font-semibold flex items-center justify-center shrink-0">
                  {activeNode.code}
                </span>
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold tracking-tight truncate">
                    {activeNode.country} · {activeNode.city}
                  </div>
                  <div className="text-[11.5px] font-mono tabular-nums text-[var(--muted-foreground)] truncate mt-0.5">
                    {activeNode.host} · {effectivePing < 0 ? '超时' : effectivePing === 0 ? '未测速' : `${effectivePing} ms`}
                  </div>
                </div>
              </div>
              <span className="text-[11px] font-mono font-medium px-2 py-0.5 rounded-md glass-surface shrink-0">
                {activeNode.protocolType.toUpperCase()}
              </span>
            </div>
          ) : (
            <button
              type="button"
              onClick={onOpenImport}
              className="w-full p-3 rounded-xl glass-well text-[12.5px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition text-center cursor-pointer"
            >
              + 点击粘贴订阅链接、Clash、JSON 或 WireGuard 配置
            </button>
          )}
        </div>
      </div>

      {/* Takeover Mode, Routing Mode & Multi-Hop Card */}
      <div className="glass-surface spotlight-card rounded-2xl p-3.5 flex flex-col gap-2.5">
        {/* Win11 Takeover Mode Switcher */}
        <div className="relative z-10 flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-semibold uppercase tracking-[0.08em] text-[var(--muted-foreground)]">接管模式 · WIN11</span>
            {!capabilities.isAdmin && takeoverMode === 'tun' && (
              <button type="button" onClick={onRelaunchAdmin} className="text-[11.5px] font-medium text-[var(--warning)] hover:underline cursor-pointer">
                需管理员提权 →
              </button>
            )}
          </div>
          <div className="grid grid-cols-3 p-1 rounded-xl glass-well gap-1">
            <button
              type="button"
              onClick={() => onChangeTakeover('system-proxy')}
              className={`py-1.5 rounded-lg text-[12px] font-medium transition cursor-pointer ${
                takeoverMode === 'system-proxy'
                  ? 'glass-surface text-[var(--foreground)] font-semibold'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
              }`}
              title="接管 Windows 系统代理（免管理员权限）"
            >
              系统代理
            </button>
            <button
              type="button"
              onClick={() => onChangeTakeover('isolated')}
              className={`py-1.5 rounded-lg text-[12px] font-medium transition cursor-pointer ${
                takeoverMode === 'isolated'
                  ? 'glass-surface text-[var(--foreground)] font-semibold'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
              }`}
              title="不改系统代理、不抢网卡，与本机其他 VPN 零冲突共存，仅应用保险箱客户端走 VEIL"
            >
              仅应用仓
            </button>
            <button
              type="button"
              onClick={() => onChangeTakeover('tun')}
              className={`py-1.5 rounded-lg text-[12px] font-medium transition cursor-pointer ${
                takeoverMode === 'tun'
                  ? 'glass-surface text-[var(--foreground)] font-semibold'
                  : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
              }`}
              title="Wintun 全局三层虚拟网卡（需管理员权限）"
            >
              TUN 网卡
            </button>
          </div>
        </div>

        {/* Genuine 3-Mode Routing Switcher */}
        <div className="relative z-10 flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-semibold uppercase tracking-[0.08em] text-[var(--muted-foreground)]">路由分流模式</span>
            <span className="font-mono text-[11.5px] text-[var(--muted-foreground)]">{ROUTING_META[routingMode].hint}</span>
          </div>
          <div className="grid grid-cols-3 p-1 rounded-xl glass-well gap-1">
            {(['rule', 'global', 'direct'] as RoutingMode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => onChangeRoutingMode(m)}
                className={`py-1.5 rounded-lg text-[12.5px] font-medium transition cursor-pointer ${
                  routingMode === m
                    ? 'glass-surface text-[var(--foreground)] font-semibold'
                    : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
                }`}
              >
                {ROUTING_META[m].label}
              </button>
            ))}
          </div>
        </div>

        {/* Multi-Hop Relay */}
        <div className="relative z-10 p-2.5 rounded-xl glass-well flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-[13px] font-semibold flex items-center gap-1.5">
                <span>双重跳板 (Multi-Hop)</span>
                <span className="px-1.5 py-0.5 rounded text-[11px] font-mono font-medium glass-surface text-[var(--muted-foreground)]">
                  detour
                </span>
              </div>
              <p className="text-[11.5px] text-[var(--muted-foreground)] mt-0.5">入口中转后再连出口，彻底隔离身份</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={multiHop}
              onClick={onToggleMultiHop}
              className="veil-switch"
            />
          </div>

          {multiHop && entryCandidates.length > 0 && (
            <div className="pt-2 border-t border-[var(--border)] flex items-center justify-between gap-2 text-xs">
              <span className="text-[var(--muted-foreground)]">入口跳板</span>
              <select
                value={entryNode?.id ?? ''}
                onChange={(e) => onChangeEntryNode(e.target.value)}
                className="bg-[var(--card)] text-[var(--foreground)] border border-[var(--border)] rounded-lg px-2 py-1 text-xs outline-none cursor-pointer max-w-[175px]"
              >
                {entryCandidates.map((n) => (
                  <option key={n.id} value={n.id}>
                    {n.code} {n.country} · {n.city}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Micro-Telemetry */}
        <div className="relative z-10 mt-auto grid grid-cols-2 gap-2 text-xs">
          <div className="p-2.5 rounded-xl glass-well flex flex-col gap-1">
            <span className="text-[11.5px] text-[var(--muted-foreground)]">NetShield 拦截规则</span>
            <span className="font-mono tabular-nums text-[14px] font-semibold tracking-tight">
              {netShieldRuleCount > 0 ? `${netShieldRuleCount} 域 · 阻断 ${blockedCount}` : '已关闭'}
            </span>
          </div>
          <div className="p-2.5 rounded-xl glass-well flex flex-col gap-1">
            <span className="text-[11.5px] text-[var(--muted-foreground)]">链路实测与审计</span>
            <button
              type="button"
              onClick={onOpenDiagnostics}
              className="text-left font-mono text-[14px] font-semibold tracking-tight hover:underline cursor-pointer"
              style={{ color: status === 'connected' && capabilities.engineMode === 'live' ? 'var(--success)' : 'var(--muted-foreground)' }}
            >
              {status === 'connected' && capabilities.engineMode === 'live' ? '远端可达 · 详情 →' : '查看自检 →'}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};

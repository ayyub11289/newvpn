import React from 'react';
import { TakeoverMode, TunnelStatus, VpnNode } from '../types';

interface RouteQuickPanelProps {
  nodes: VpnNode[];
  activeNode: VpnNode | null;
  entryNode: VpnNode | null;
  multiHop: boolean;
  status: TunnelStatus;
  takeoverMode: TakeoverMode;
  activeIp: string;
  pingTesting: boolean;
  protectedAppCount: number;
  runningVaultCount: number;
  onSelectNode: (id: string) => void;
  onSelectFastest: () => void;
  onOpenNodes: () => void;
  onOpenVault: () => void;
  onOpenImport: () => void;
  getEffectivePing: (n: VpnNode) => number;
}

const TAKEOVER_BADGE: Record<TakeoverMode, string> = {
  'system-proxy': 'Windows 系统代理',
  isolated: '仅应用仓 · 双VPN共存',
  tun: 'Wintun 全局网卡'
};

export const RouteQuickPanel: React.FC<RouteQuickPanelProps> = ({
  nodes,
  activeNode,
  entryNode,
  multiHop,
  status,
  takeoverMode,
  activeIp,
  pingTesting,
  protectedAppCount,
  runningVaultCount,
  onSelectNode,
  onSelectFastest,
  onOpenNodes,
  onOpenVault,
  onOpenImport,
  getEffectivePing
}) => {
  return (
    <div className="glass-surface spotlight-card rounded-2xl p-4 flex flex-col gap-3.5">
      {/* Top Route Topology & Quick Actions */}
      <div className="relative z-10 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <div className="glass-well rounded-xl px-3 py-1.5 text-xs font-mono flex items-center gap-2">
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{
                background:
                  status === 'connected'
                    ? 'var(--success)'
                    : status === 'connecting'
                    ? 'var(--warning)'
                    : 'var(--muted-foreground)'
              }}
            />
            <span className="text-[var(--muted-foreground)]">LOCAL</span>
            <span className="opacity-60">⟶</span>
            <span className="font-semibold text-[var(--foreground)] truncate">
              {!activeNode
                ? '尚未导入节点'
                : multiHop && entryNode && entryNode.id !== activeNode.id
                ? `${entryNode.city} ⟶ ${activeNode.city}`
                : `${activeNode.code} · ${activeNode.country} ${activeNode.city}`}
            </span>
          </div>

          <span className="px-2.5 py-1 rounded-lg text-[11.5px] font-medium glass-well text-[var(--muted-foreground)]">
            {TAKEOVER_BADGE[takeoverMode]}
          </span>

          {status === 'connected' && activeIp && activeIp !== '本地直连' && (
            <span className="px-2.5 py-1 rounded-lg text-[11.5px] font-mono glass-well text-[var(--foreground)]">
              出口 {activeIp}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={pingTesting}
            onClick={onSelectFastest}
            className="px-3 py-1.5 rounded-xl text-xs font-medium glass-well hover:opacity-90 disabled:opacity-55 transition cursor-pointer"
          >
            {pingTesting ? '真协议测速中...' : '⚡ 测速优选节点'}
          </button>
          <button
            type="button"
            onClick={onOpenVault}
            className="px-3 py-1.5 rounded-xl text-xs font-medium glass-well hover:opacity-90 transition cursor-pointer flex items-center gap-1.5"
          >
            <span>🛡️ 应用保险箱</span>
            <span
              className="font-mono font-semibold"
              style={{ color: runningVaultCount > 0 ? 'var(--success)' : 'var(--muted-foreground)' }}
            >
              {runningVaultCount > 0 ? `${runningVaultCount} 运行中` : protectedAppCount}
            </span>
          </button>
        </div>
      </div>

      {/* Quick Node Switcher Grid */}
      <div className="relative z-10 pt-2.5 border-t border-[var(--card-border)] flex flex-col gap-2">
        <div className="flex items-center justify-between text-xs">
          <span className="font-medium text-[var(--muted-foreground)]">
            常用线路快切 {nodes.length > 0 ? `(${nodes.length})` : ''}
          </span>
          <div className="flex items-center gap-3">
            {nodes.length > 8 && (
              <button
                type="button"
                onClick={onOpenNodes}
                className="text-xs text-[var(--link)] hover:underline cursor-pointer"
              >
                查看全部 {nodes.length} 条线路 →
              </button>
            )}
            <button
              type="button"
              onClick={onOpenImport}
              className="text-xs font-medium text-[var(--link)] hover:underline cursor-pointer"
            >
              + 导入订阅/配置
            </button>
          </div>
        </div>

        {nodes.length === 0 ? (
          <button
            type="button"
            onClick={onOpenImport}
            className="w-full py-5 px-4 rounded-xl glass-well text-xs text-[var(--muted-foreground)] hover:text-[var(--foreground)] transition text-center cursor-pointer"
          >
            暂无节点，点击这里导入你的订阅链接 / sing-box JSON / Clash / WireGuard 配置 →
          </button>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
            {nodes.slice(0, 9).map((n) => {
              const active = activeNode ? n.id === activeNode.id : false;
              const p = getEffectivePing(n);
              const pingLabel = p < 0 ? '超时' : p === 0 ? '未测速' : `${p} ms`;
              const pingColor =
                p < 0
                  ? 'var(--error)'
                  : p === 0
                  ? 'var(--muted-foreground)'
                  : p < 120
                  ? 'var(--success)'
                  : p < 240
                  ? 'var(--warning)'
                  : 'var(--error)';

              return (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => onSelectNode(n.id)}
                  className={`px-3 py-2 rounded-xl text-left transition cursor-pointer flex items-center justify-between gap-2 ${
                    active
                      ? 'glass-surface border border-[var(--primary)]/50 font-semibold'
                      : 'glass-well hover:opacity-90'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="px-1.5 py-0.5 rounded-md glass-surface font-mono text-[11px] font-semibold shrink-0">
                      {n.code}
                    </span>
                    <span className="text-[12.5px] truncate">
                      {n.country} · {n.city}
                    </span>
                  </div>
                  <span
                    className="font-mono tabular-nums text-[11.5px] shrink-0"
                    style={{ color: pingColor }}
                  >
                    {pingLabel}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

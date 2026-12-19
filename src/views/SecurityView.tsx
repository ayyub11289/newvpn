import React, { useState } from 'react';
import { AutoPilotRule, SecurityToggle, SplitAppRule, TakeoverMode } from '../types';

interface SecurityViewProps {
  autopilot: AutoPilotRule[];
  security: SecurityToggle[];
  splitApps: SplitAppRule[];
  takeoverMode: TakeoverMode;
  wifiSsid: string | null;
  wifiOpen: boolean;
  autoStart: boolean;
  encryptedVault: boolean;
  vaultWarning?: string;
  onToggleAutoStart: () => void;
  onToggleAutoPilot: (id: AutoPilotRule['id']) => void;
  onToggleSecurity: (id: SecurityToggle['id']) => void;
  onToggleSplitApp: (id: string) => void;
  onAddSplitApp: (name: string, executables: string[], mode: 'proxy' | 'bypass') => void;
  onRemoveSplitApp: (id: string) => void;
  onSimulateWifi: () => void;
}

const BUILTIN_SPLIT_IDS = new Set(['browser', 'terminal', 'wechat', 'steam', 'spotify']);

export const SecurityView: React.FC<SecurityViewProps> = ({
  autopilot,
  security,
  splitApps,
  takeoverMode,
  wifiSsid,
  wifiOpen,
  autoStart,
  encryptedVault,
  vaultWarning,
  onToggleAutoStart,
  onToggleAutoPilot,
  onToggleSecurity,
  onToggleSplitApp,
  onAddSplitApp,
  onRemoveSplitApp,
  onSimulateWifi
}) => {
  const [customName, setCustomName] = useState('');
  const [customProc, setCustomProc] = useState('');
  const [customMode, setCustomMode] = useState<'proxy' | 'bypass'>('bypass');
  const [procErr, setProcErr] = useState<string | null>(null);

  const handleAddCustomApp = (e: React.FormEvent) => {
    e.preventDefault();
    const rawProcs = customProc
      .split(/[,;，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => (s.toLowerCase().endsWith('.exe') ? s : `${s}.exe`));

    if (rawProcs.length === 0) {
      setProcErr('请输入至少一个进程名（如 clash.exe 或 DingTalk.exe）');
      return;
    }
    setProcErr(null);
    const label = customName.trim() || rawProcs[0];
    onAddSplitApp(label, rawProcs, customMode);
    setCustomName('');
    setCustomProc('');
  };

  return (
    <main className="grid grid-cols-1 lg:grid-cols-12 gap-3.5">
      {/* Auto-Pilot Smart Rules */}
      <section className="lg:col-span-4 glass-surface spotlight-card rounded-2xl p-5 flex flex-col gap-4">
        <div className="relative z-10 flex items-start justify-between gap-2">
          <div>
            <h2 className="text-[15px] font-semibold tracking-tight">场景自动化 · Auto-Pilot</h2>
            <p className="text-xs text-[var(--muted-foreground)] mt-0.5">
              当前无线网络：
              {wifiSsid ? `${wifiSsid}${wifiOpen ? '（开放未加密 ⚠️）' : '（已加密）'}` : '以太网 / 未连接 Wi-Fi'}
            </p>
          </div>
          <button
            type="button"
            onClick={onSimulateWifi}
            className="px-2.5 py-1 rounded-lg glass-well text-xs font-medium text-[var(--link)] hover:underline shrink-0 cursor-pointer"
          >
            测试热点接管
          </button>
        </div>

        <div className="relative z-10 flex flex-col gap-2.5">
          {autopilot.map((rule) => (
            <div key={rule.id} className="p-3 rounded-xl glass-well flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold">{rule.title}</div>
                <p className="text-xs text-[var(--muted-foreground)] mt-0.5">{rule.desc}</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={rule.enabled}
                onClick={() => onToggleAutoPilot(rule.id)}
                className="veil-switch"
              />
            </div>
          ))}
        </div>
      </section>

      {/* Zero-Trust Security Shield */}
      <section className="lg:col-span-4 glass-surface spotlight-card rounded-2xl p-5 flex flex-col gap-4">
        <div className="relative z-10 flex items-start justify-between gap-2">
          <div>
            <h2 className="text-[15px] font-semibold tracking-tight">零信任护盾 · Security Shield</h2>
            <p className="text-xs mt-0.5" style={{ color: encryptedVault ? 'var(--muted-foreground)' : 'var(--warning)' }}>
              凭据与策略存储：{encryptedVault ? 'Windows DPAPI 已加密持久化 ✓（修改实时热重载）' : vaultWarning || 'DPAPI 不可用，仅内存保留'}
            </p>
          </div>
        </div>
        <div className="relative z-10 flex flex-col divide-y divide-[var(--card-border)]">
          <div className="py-3 pt-1 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold">Windows 11 开机静默自启动</div>
              <p className="text-xs text-[var(--muted-foreground)] mt-0.5">
                系统登录后自动静默驻留右下角托盘，不弹窗打扰
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoStart}
              onClick={onToggleAutoStart}
              className="veil-switch"
            />
          </div>
          {security.map((item) => (
            <div key={item.id} className="py-3 first:pt-1 last:pb-1 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold">{item.title}</div>
                <p className="text-xs text-[var(--muted-foreground)] mt-0.5">{item.desc}</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={item.enabled}
                onClick={() => onToggleSecurity(item.id)}
                className="veil-switch"
              />
            </div>
          ))}
        </div>
      </section>

      {/* Per-App Split Tunneling */}
      <section className="lg:col-span-4 glass-surface spotlight-card rounded-2xl p-5 flex flex-col gap-3.5">
        <div className="relative z-10 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-[15px] font-semibold tracking-tight">应用级分流 · Split Tunnel</h2>
            <p className="text-xs text-[var(--muted-foreground)] mt-0.5">
              {takeoverMode === 'tun'
                ? 'TUN 模式已启用：按进程名精准匹配所有流量'
                : '提示：进程级分流在 TUN 虚拟网卡模式下对所有应用完整生效'}
            </p>
          </div>
          <span className="text-xs font-mono px-2 py-0.5 rounded-lg glass-well text-[var(--muted-foreground)] shrink-0">
            process_name
          </span>
        </div>

        {/* Add Custom Process Form */}
        <form onSubmit={handleAddCustomApp} className="relative z-10 p-3 rounded-xl glass-well flex flex-col gap-2">
          <div className="grid grid-cols-2 gap-1.5">
            <input
              type="text"
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              placeholder="应用备注（如：钉钉）"
              className="px-2.5 py-1.5 rounded-lg text-xs glass-surface text-[var(--foreground)] placeholder-[var(--placeholder)] outline-none"
            />
            <input
              type="text"
              value={customProc}
              onChange={(e) => setCustomProc(e.target.value)}
              placeholder="进程名（如 DingTalk.exe）"
              className="px-2.5 py-1.5 rounded-lg text-xs font-mono glass-surface text-[var(--foreground)] placeholder-[var(--placeholder)] outline-none"
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1 text-xs">
              <button
                type="button"
                onClick={() => setCustomMode('bypass')}
                className={`px-2 py-1 rounded-md cursor-pointer transition ${
                  customMode === 'bypass' ? 'glass-surface font-semibold text-[var(--foreground)]' : 'text-[var(--muted-foreground)]'
                }`}
              >
                本地直连
              </button>
              <button
                type="button"
                onClick={() => setCustomMode('proxy')}
                className={`px-2 py-1 rounded-md cursor-pointer transition ${
                  customMode === 'proxy' ? 'glass-surface font-semibold text-[var(--foreground)]' : 'text-[var(--muted-foreground)]'
                }`}
              >
                加密代理
              </button>
            </div>
            <button
              type="submit"
              className="px-3 py-1 rounded-lg bg-[var(--primary)] text-[var(--primary-foreground)] text-xs font-semibold hover:opacity-90 transition cursor-pointer"
            >
              + 添加进程
            </button>
          </div>
          {procErr && <p className="text-[11px] text-[var(--warning)]">{procErr}</p>}
        </form>

        <div className="relative z-10 flex flex-col gap-2 max-h-[340px] overflow-y-auto pr-0.5">
          {splitApps.map((app) => {
            const isProxy = app.mode === 'proxy';
            const isCustom = !BUILTIN_SPLIT_IDS.has(app.id);
            return (
              <div
                key={app.id}
                className="w-full p-2.5 rounded-xl glass-well flex items-center justify-between gap-2 text-left"
              >
                <button
                  type="button"
                  onClick={() => onToggleSplitApp(app.id)}
                  className="flex-1 min-w-0 flex items-center justify-between gap-2 text-left cursor-pointer hover:opacity-95"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[var(--foreground)] truncate">{app.name}</div>
                    <div className="text-xs font-mono text-[var(--muted-foreground)] truncate mt-0.5">{app.proc}</div>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium shrink-0 ${
                      isProxy
                        ? 'glass-surface text-[var(--foreground)] font-semibold'
                        : 'border border-[var(--border)] text-[var(--muted-foreground)]'
                    }`}
                  >
                    {isProxy ? '● 加密代理' : '○ 本地直连'}
                  </span>
                </button>
                {isCustom && (
                  <button
                    type="button"
                    onClick={() => onRemoveSplitApp(app.id)}
                    title="移除自定义分流进程"
                    className="px-1.5 py-1 rounded text-xs text-[var(--muted-foreground)] hover:text-[var(--error)] cursor-pointer shrink-0"
                  >
                    ✕
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </main>
  );
};

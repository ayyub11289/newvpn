import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppVaultRuntimeState,
  AutoPilotRule,
  CoreCapabilities,
  LeakAuditItem,
  MapProjection,
  NavTab,
  ProtectedAppItem,
  ProtocolMode,
  RoutingMode,
  SecurityToggle,
  SplitAppRule,
  SubscriptionProfile,
  TakeoverMode,
  TunnelStatus,
  UpdateState,
  VpnNode
} from './types';
import {
  DEFAULT_AUTOPILOT,
  DEFAULT_SECURITY,
  DEFAULT_SPLIT_APPS
} from './data/worldBitmap';
import { soundEngine } from './audio/soundEngine';
import { TitleBar } from './components/TitleBar';
import { PowerDial } from './components/PowerDial';
import { SpatialGlobe } from './components/SpatialGlobe';
import { TelemetrySpline } from './components/TelemetrySpline';
import { CommandItem, CommandPalette } from './components/CommandPalette';
import { SubscriptionModal } from './components/SubscriptionModal';
import { NodesView } from './views/NodesView';
import { AppVaultView } from './views/AppVaultView';
import { SecurityView } from './views/SecurityView';
import { DiagnosticsView } from './views/DiagnosticsView';

const KEY_HASHES = ['9f8a…4e2c', '3c71…b809', 'e412…7d9a', '7a05…c31f'];
const HISTORY_LEN = 50;
const LEGACY_NODES_KEY = 'veil_custom_nodes';
const LEGACY_SUBS_KEY = 'veil_subscriptions_v1';

export const App: React.FC = () => {
  const [nodes, setNodes] = useState<VpnNode[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionProfile[]>([]);
  const [encryptedVault, setEncryptedVault] = useState(true);
  const [vaultWarning, setVaultWarning] = useState<string | undefined>(undefined);

  const [refreshingSubId, setRefreshingSubId] = useState<string | null>(null);
  const [refreshingAllSubs, setRefreshingAllSubs] = useState(false);

  const [tab, setTab] = useState<NavTab>('overview');
  const [projection, setProjection] = useState<MapProjection>('globe');
  const [status, setStatus] = useState<TunnelStatus>('disconnected');
  const [handshakeStep, setHandshakeStep] = useState(0);
  const [activeNodeId, setActiveNodeId] = useState<string | null>(null);
  const [entryNodeId, setEntryNodeId] = useState<string | null>(null);
  const [multiHop, setMultiHop] = useState(false);
  const [protocol, setProtocol] = useState<ProtocolMode>('wireguard');
  const [routingMode, setRoutingMode] = useState<RoutingMode>('rule');
  const [takeoverMode, setTakeoverMode] = useState<TakeoverMode>('system-proxy');
  const [ipMasked, setIpMasked] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [lightMode, setLightMode] = useState(false);
  const [autoStart, setAutoStart] = useState(false);
  const [killSwitchTripped, setKillSwitchTripped] = useState(false);
  const [lastError, setLastError] = useState<string | undefined>(undefined);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const [uptimeSeconds, setUptimeSeconds] = useState(0);
  const [keyRotateSeconds, setKeyRotateSeconds] = useState(180);
  const [keyIdx, setKeyIdx] = useState(0);
  const [blockedCount, setBlockedCount] = useState(0);
  const [netShieldRuleCount, setNetShieldRuleCount] = useState(25);
  const [totalGB, setTotalGB] = useState(0);
  const [downSpeed, setDownSpeed] = useState(0);
  const [upSpeed, setUpSpeed] = useState(0);
  const [activeIp, setActiveIp] = useState('本地直连');
  const [livePing, setLivePing] = useState(0);
  const [liveJitter, setLiveJitter] = useState(0);
  const [pingTesting, setPingTesting] = useState(false);
  const [mixedPort, setMixedPort] = useState(7890);
  const [socksPort, setSocksPort] = useState(7891);
  const [speedTesting, setSpeedTesting] = useState(false);
  const [wifiSsid, setWifiSsid] = useState<string | null>(null);
  const [wifiOpen, setWifiOpen] = useState(false);
  const [downHistory, setDownHistory] = useState<number[]>(() => Array(HISTORY_LEN).fill(0));
  const [upHistory, setUpHistory] = useState<number[]>(() => Array(HISTORY_LEN).fill(0));

  const [autopilot, setAutopilot] = useState<AutoPilotRule[]>(DEFAULT_AUTOPILOT);
  const [security, setSecurity] = useState<SecurityToggle[]>(DEFAULT_SECURITY);
  const [splitApps, setSplitApps] = useState<SplitAppRule[]>(DEFAULT_SPLIT_APPS);
  const [protectedApps, setProtectedApps] = useState<ProtectedAppItem[]>([]);
  const [vaultRuntime, setVaultRuntime] = useState<AppVaultRuntimeState>({
    runningAppIds: [],
    unprotectedRunningAppIds: [],
    guardActive: false
  });
  const [launchingAppId, setLaunchingAppId] = useState<string | null>(null);

  const [capabilities, setCapabilities] = useState<CoreCapabilities>({
    hasSingBox: false,
    hasWintun: false,
    isAdmin: false,
    platform: 'win32',
    binDir: '',
    engineMode: 'demo'
  });

  const [updateState, setUpdateState] = useState<UpdateState>({
    status: 'idle',
    currentVersion: '1.5.0',
    latestVersion: null,
    releaseUrl: 'https://github.com/ayyub11289/newvpn/releases',
    progress: 0,
    message: '点击检查 GitHub Releases 新版本'
  });

  const [auditItems, setAuditItems] = useState<LeakAuditItem[]>([
    { id: 'tunnel-probe', title: '隧道端到端远端连通实测', detail: '连接真实内核后经本地代理端口实测公网可达性与出口 IP', status: 'idle', badge: '待检测', verified: false, checkType: 'live-probe' },
    { id: 'dns-check', title: '系统 DNS 与隧道解析范围', detail: '检测当前接管模式下的实际网卡 DNS 与解析范围', status: 'idle', badge: '待检测', verified: false, checkType: 'config-only' },
    { id: 'killswitch-scope', title: '断线保护 (Kill Switch) 真实保护边界', detail: '仅检查配置：展示系统代理与 TUN 模式的真实保护上限', status: 'idle', badge: '仅检查了配置', verified: false, checkType: 'config-only' },
    { id: 'policy-shield', title: 'NetShield 与浏览器 WebRTC 说明', detail: '仅检查配置：展示内核路由规则与外部浏览器防护边界', status: 'idle', badge: '仅检查了配置', verified: false, checkType: 'config-only' }
  ]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3400);
  }, []);

  const activeNode = useMemo<VpnNode | null>(
    () => (nodes.length === 0 ? null : nodes.find((n) => n.id === activeNodeId) || nodes[0]),
    [nodes, activeNodeId]
  );
  const entryNode = useMemo<VpnNode | null>(
    () => (nodes.length === 0 ? null : nodes.find((n) => n.id === entryNodeId) || nodes[0]),
    [nodes, entryNodeId]
  );

  const showSessionHash = useMemo(
    () => security.find((s) => s.id === 'pqkem')?.enabled ?? true,
    [security]
  );

  const getEffectivePing = useCallback(
    (node: VpnNode) => {
      if (status === 'connected' && activeNode && node.id === activeNode.id && livePing > 0) {
        return livePing;
      }
      if (node.ping < 0) return -1;
      if (node.ping === 0) return 0;
      if (!multiHop || !entryNode || node.id === entryNode.id || entryNode.ping <= 0) return node.ping;
      return Math.round(entryNode.ping * 0.85 + node.ping * 0.65);
    },
    [status, activeNode, livePing, multiHop, entryNode]
  );

  useEffect(() => {
    document.documentElement.classList.toggle('light', lightMode);
    document.documentElement.classList.toggle('dark', !lightMode);
  }, [lightMode]);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const card = (e.target as HTMLElement | null)?.closest('.spotlight-card') as HTMLElement | null;
      if (!card) return;
      const rect = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${e.clientX - rect.left}px`);
      card.style.setProperty('--my', `${e.clientY - rect.top}px`);
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, []);

  // Load encrypted DPAPI vault & migrate any legacy plaintext localStorage data once
  const refreshSystemState = useCallback(async () => {
    if (!window.veilAPI) return;
    const [cap, auto, upd, vault, appRt] = await Promise.all([
      window.veilAPI.getCapabilities(),
      window.veilAPI.getAutoStart(),
      window.veilAPI.getUpdateState(),
      window.veilAPI.getVault(),
      window.veilAPI.getAppVaultRuntime()
    ]);

    setCapabilities(cap);
    setAutoStart(auto);
    setUpdateState(upd);
    setVaultRuntime(appRt);
    setEncryptedVault(vault.encryptedAtRest);
    setVaultWarning(vault.storageWarning);

    let customNodes = vault.customNodes;
    let subs = vault.subscriptions;

    try {
      const legacyNodesRaw = localStorage.getItem(LEGACY_NODES_KEY);
      const legacySubsRaw = localStorage.getItem(LEGACY_SUBS_KEY);
      if (legacyNodesRaw || legacySubsRaw) {
        if (customNodes.length === 0 && legacyNodesRaw) {
          const parsed = JSON.parse(legacyNodesRaw) as VpnNode[];
          if (Array.isArray(parsed)) customNodes = parsed;
        }
        if (subs.length === 0 && legacySubsRaw) {
          const parsedS = JSON.parse(legacySubsRaw) as SubscriptionProfile[];
          if (Array.isArray(parsedS)) subs = parsedS;
        }
        const saved = await window.veilAPI.updateVault({ customNodes, subscriptions: subs });
        setEncryptedVault(saved.encryptedAtRest);
        setVaultWarning(saved.storageWarning);
        if (saved.encryptedAtRest) {
          localStorage.removeItem(LEGACY_NODES_KEY);
          localStorage.removeItem(LEGACY_SUBS_KEY);
        }
      }
    } catch {
      // ignore migration errors
    }

    setNodes(customNodes);
    setSubscriptions(subs);
    if (vault.activeNodeId && customNodes.some((n) => n.id === vault.activeNodeId)) {
      setActiveNodeId(vault.activeNodeId);
    } else if (customNodes[0]) {
      setActiveNodeId(customNodes[0].id);
    } else {
      setActiveNodeId(null);
    }
    if (vault.entryNodeId) setEntryNodeId(vault.entryNodeId);
    setMultiHop(vault.multiHop);
    setProtocol(vault.protocol);
    setRoutingMode(vault.routingMode || 'rule');
    setTakeoverMode(vault.takeoverMode);
    if (vault.security?.length) setSecurity(vault.security);
    if (vault.autopilot?.length) setAutopilot(vault.autopilot);
    if (vault.splitApps?.length) setSplitApps(vault.splitApps);
    if (Array.isArray(vault.protectedApps)) setProtectedApps(vault.protectedApps);
  }, []);

  useEffect(() => {
    void refreshSystemState();
  }, [refreshSystemState]);

  // Keep synced when Tray Popover modifies active node, routing mode, or vault
  useEffect(() => {
    if (!window.veilAPI) return;
    return window.veilAPI.onVaultChanged((v) => {
      setEncryptedVault(v.encryptedAtRest);
      setVaultWarning(v.storageWarning);
      setSubscriptions(v.subscriptions);
      setNodes(v.customNodes);
      setActiveNodeId(v.activeNodeId || v.customNodes[0]?.id || null);
      if (v.entryNodeId) setEntryNodeId(v.entryNodeId);
      setMultiHop(v.multiHop);
      setProtocol(v.protocol);
      setRoutingMode(v.routingMode || 'rule');
      setTakeoverMode(v.takeoverMode);
      if (v.security?.length) setSecurity(v.security);
      if (v.autopilot?.length) setAutopilot(v.autopilot);
      if (v.splitApps?.length) setSplitApps(v.splitApps);
      if (Array.isArray(v.protectedApps)) setProtectedApps(v.protectedApps);
    });
  }, []);

  useEffect(() => {
    if (!window.veilAPI) return;
    return window.veilAPI.onAppVaultRuntime((rt) => {
      setVaultRuntime(rt);
    });
  }, []);

  useEffect(() => {
    if (!window.veilAPI) return;
    return window.veilAPI.onUpdateState((next) => {
      setUpdateState(next);
      if (next.status === 'available' && next.latestVersion) {
        showToast(`发现 VEIL VPN 新版本 v${next.latestVersion}，可在「链路诊断」一键升级`);
      } else if (next.status === 'downloaded') {
        soundEngine.playConnected();
        showToast('新版本下载完成，点击「重启并安装」即可升级');
      }
    });
  }, [showToast]);

  const prevStatusRef = useRef<TunnelStatus>('disconnected');
  const prevStepRef = useRef<number>(0);
  const lastErrorRef = useRef<string | undefined>(undefined);
  const autoConnectedWifiRef = useRef<string | null>(null);
  const wasConnectedBeforeSleepRef = useRef<boolean>(false);

  const pickBestLatencyNode = useCallback(
    (candidateNodes: VpnNode[], fallback: VpnNode | null): VpnNode | null => {
      const reachable = candidateNodes.filter((n) => n.source !== 'demo' && n.ping > 0);
      if (reachable.length === 0) return fallback;
      return reachable.reduce((best, cur) => (cur.ping < best.ping ? cur : best), reachable[0]);
    },
    []
  );

  const connectWithNode = useCallback(
    async (
      targetNode: VpnNode,
      opts?: {
        multiHop?: boolean;
        protocol?: ProtocolMode;
        routingMode?: RoutingMode;
        takeoverMode?: TakeoverMode;
        security?: SecurityToggle[];
        autopilot?: AutoPilotRule[];
        splitApps?: SplitAppRule[];
      }
    ) => {
      const mh = opts?.multiHop ?? multiHop;
      const pr = opts?.protocol ?? protocol;
      const rm = opts?.routingMode ?? routingMode;
      const tm = opts?.takeoverMode ?? takeoverMode;
      const sec = opts?.security ?? security;
      const ap = opts?.autopilot ?? autopilot;
      const sp = opts?.splitApps ?? splitApps;

      if (tm === 'tun' && !capabilities.isAdmin && capabilities.hasSingBox) {
        showToast('TUN 虚拟网卡需要管理员权限，请点击「需管理员提权」或切回系统代理模式');
      }

      soundEngine.playStep(0);
      setActiveNodeId(targetNode.id);

      if (window.veilAPI) {
        await window.veilAPI.updateVault({
          activeNodeId: targetNode.id,
          multiHop: mh,
          protocol: pr,
          routingMode: rm,
          takeoverMode: tm,
          security: sec,
          autopilot: ap,
          splitApps: sp
        });
        await window.veilAPI.connect({
          node: targetNode,
          entryNode: entryNode || undefined,
          multiHop: mh,
          protocol: pr,
          routingMode: rm,
          takeoverMode: tm,
          security: sec,
          autopilot: ap,
          splitApps: sp
        });
      } else {
        setStatus('connected');
        setActiveIp(targetNode.ip);
        soundEngine.playConnected();
      }
    },
    [multiHop, protocol, routingMode, takeoverMode, capabilities, entryNode, security, autopilot, splitApps, showToast]
  );

  useEffect(() => {
    if (!window.veilAPI) return;
    return window.veilAPI.onTelemetry((snap) => {
      if (snap.status === 'connected' && prevStatusRef.current !== 'connected') {
        soundEngine.playConnected();
        setKeyIdx((k) => k + 1);
        setKeyRotateSeconds(180);
      } else if (snap.status === 'connecting' && snap.handshakeStep !== prevStepRef.current) {
        soundEngine.playStep(snap.handshakeStep);
      }
      prevStatusRef.current = snap.status;
      prevStepRef.current = snap.handshakeStep;

      setStatus(snap.status);
      setHandshakeStep(snap.handshakeStep);
      setKillSwitchTripped(snap.killSwitchTripped);
      setCapabilities((prev) => (prev.engineMode === snap.engineMode ? prev : { ...prev, engineMode: snap.engineMode }));
      setDownSpeed(snap.downMBps);
      setUpSpeed(snap.upMBps);
      setTotalGB(snap.totalGB);
      setUptimeSeconds(snap.uptimeSeconds);
      setBlockedCount(snap.blockedCount);
      setNetShieldRuleCount(snap.netShieldRuleCount);
      setActiveIp(snap.activeIp);
      setLivePing(snap.activePing || 0);
      setLiveJitter(snap.activeJitter || 0);
      setMixedPort(snap.mixedPort || 7890);
      setSocksPort(snap.socksPort || 7891);
      setSpeedTesting(Boolean(snap.speedTesting));
      setWifiSsid(snap.wifiSsid);
      setWifiOpen(Boolean(snap.wifiOpen));
      setDownHistory((prev) => [...prev.slice(1), snap.downMBps]);
      setUpHistory((prev) => [...prev.slice(1), snap.upMBps]);

      // Keep active node's stored latency synced with real measured tunnel RTT
      if (snap.status === 'connected' && snap.activeNodeId && snap.activePing > 0) {
        setNodes((prev) => {
          const idx = prev.findIndex((n) => n.id === snap.activeNodeId);
          if (idx < 0 || prev[idx].ping === snap.activePing) return prev;
          const next = [...prev];
          next[idx] = { ...next[idx], ping: snap.activePing };
          return next;
        });
      }

      if (!snap.wifiOpen || !snap.wifiSsid) {
        autoConnectedWifiRef.current = null;
      }

      if (snap.status === 'connected') {
        setKeyRotateSeconds((prev) => (prev <= 1 ? 180 : prev - 1));
      }
      if (snap.error && snap.error !== lastErrorRef.current) {
        lastErrorRef.current = snap.error;
        setLastError(snap.error);
        showToast(`连接失败: ${snap.error}`);
      } else if (!snap.error) {
        lastErrorRef.current = undefined;
        setLastError(undefined);
      }
    });
  }, [showToast]);

  // Real Auto-Pilot: auto-connect when joining an open/unencrypted public Wi-Fi hotspot
  useEffect(() => {
    const wifiAutoEnabled = autopilot.find((r) => r.id === 'wifi')?.enabled ?? false;
    if (!wifiAutoEnabled || !wifiOpen || !wifiSsid) return;
    if (status !== 'disconnected' || !activeNode) return;
    if (autoConnectedWifiRef.current === wifiSsid) return;

    autoConnectedWifiRef.current = wifiSsid;
    const preferFastest = autopilot.find((r) => r.id === 'media-4k')?.enabled ?? false;
    const target = preferFastest ? pickBestLatencyNode(nodes, activeNode) || activeNode : activeNode;
    showToast(`检测到未加密开放 Wi-Fi「${wifiSsid}」，Auto-Pilot 已自动拉起加密隧道`);
    void connectWithNode(target);
  }, [wifiOpen, wifiSsid, autopilot, status, activeNode, nodes, pickBestLatencyNode, connectWithNode, showToast]);

  // Windows Sleep / Wake (system-suspend / system-resume) tunnel health check & self-healing
  useEffect(() => {
    if (!window.veilAPI) return;
    return window.veilAPI.onQuickAction((action) => {
      if (action.startsWith('vault-alert:')) {
        showToast(action.slice('vault-alert:'.length));
        return;
      }
      if (action === 'system-suspend') {
        wasConnectedBeforeSleepRef.current = prevStatusRef.current === 'connected';
      } else if (action === 'system-resume') {
        const shouldVerify = prevStatusRef.current === 'connected' || wasConnectedBeforeSleepRef.current;
        wasConnectedBeforeSleepRef.current = false;
        if (!shouldVerify || !activeNode) return;

        window.setTimeout(async () => {
          if (!window.veilAPI) return;
          const netShield = security.find((s) => s.id === 'netshield')?.enabled ?? true;
          const killSwitch = security.find((s) => s.id === 'killswitch')?.enabled ?? true;
          const audit = await window.veilAPI.runLeakAudit(takeoverMode, netShield, killSwitch);
          const tunnelItem = audit.find((i) => i.id === 'tunnel-probe');
          if (!tunnelItem || tunnelItem.status !== 'pass') {
            const preferFastest = autopilot.find((r) => r.id === 'media-4k')?.enabled ?? false;
            const target = preferFastest ? pickBestLatencyNode(nodes, activeNode) || activeNode : activeNode;
            showToast('系统睡眠唤醒：检测到旧隧道失活，正在自动重连...');
            await connectWithNode(target);
          } else {
            setAuditItems(audit);
          }
        }, 2600);
      }
    });
  }, [activeNode, security, takeoverMode, autopilot, nodes, pickBestLatencyNode, connectWithNode, showToast]);

  const persistVaultNodes = useCallback(async (allNodes: VpnNode[], subs: SubscriptionProfile[], newActiveId?: string) => {
    const customOnly = allNodes.filter((n) => n.source !== 'demo');
    if (window.veilAPI) {
      await window.veilAPI.updateVault({
        customNodes: customOnly,
        subscriptions: subs,
        ...(newActiveId ? { activeNodeId: newActiveId } : {})
      });
    }
  }, []);

  const handleSelectBestNodeAndConnect = useCallback(async () => {
    if (!window.veilAPI || nodes.length === 0) {
      setImportOpen(true);
      return;
    }
    if (pingTesting) return;
    setPingTesting(true);
    soundEngine.playTick(980);
    showToast('正在通过 sing-box 真协议并发实测各节点真实往返延迟...');
    try {
      const rttMap = await window.veilAPI.pingNodesReal(nodes);
      const measured = nodes.map((n) => (n.id in rttMap ? { ...n, ping: rttMap[n.id] } : n));
      setNodes(measured);
      const best = pickBestLatencyNode(measured, null);
      if (!best || best.ping <= 0) {
        await persistVaultNodes(measured, subscriptions);
        showToast('所有节点真协议穿透测试均未连通，请检查订阅或端口');
        return;
      }
      await persistVaultNodes(measured, subscriptions, best.id);
      setTab('overview');
      showToast(`已优选最低真实延迟节点：${best.country} · ${best.city} (${best.ping} ms)`);
      await connectWithNode(best);
    } finally {
      setPingTesting(false);
    }
  }, [nodes, pingTesting, subscriptions, pickBestLatencyNode, persistVaultNodes, connectWithNode, showToast]);

  const handleToggleConnect = useCallback(async () => {
    if (status === 'connected' || status === 'connecting') {
      soundEngine.playDisconnect();
      if (window.veilAPI) await window.veilAPI.disconnect();
      else setStatus('disconnected');
    } else if (activeNode) {
      const preferFastest = autopilot.find((r) => r.id === 'media-4k')?.enabled ?? false;
      const target = preferFastest ? pickBestLatencyNode(nodes, activeNode) || activeNode : activeNode;
      await connectWithNode(target);
    } else {
      setImportOpen(true);
    }
  }, [status, activeNode, autopilot, nodes, pickBestLatencyNode, connectWithNode]);

  const handleSelectNode = useCallback(
    (id: string) => {
      const target = nodes.find((n) => n.id === id);
      if (!target) return;
      setTab('overview');
      void connectWithNode(target);
    },
    [nodes, connectWithNode]
  );

  const handleRunAudit = useCallback(async () => {
    setAuditLoading(true);
    soundEngine.playTick(960);
    try {
      const netShield = security.find((s) => s.id === 'netshield')?.enabled ?? true;
      const killSwitch = security.find((s) => s.id === 'killswitch')?.enabled ?? true;
      if (window.veilAPI) {
        const res = await window.veilAPI.runLeakAudit(takeoverMode, netShield, killSwitch);
        setAuditItems(res);
      }
      if (status === 'connected') {
        soundEngine.playConnected();
        showToast('链路实测与策略校验完成');
      } else {
        showToast('当前未连接，请连接真实节点后执行实测');
      }
    } finally {
      setAuditLoading(false);
    }
  }, [security, takeoverMode, status, showToast]);

  const handleCopyProxyEnv = useCallback(() => {
    const cmd = `$env:HTTPS_PROXY="http://127.0.0.1:${mixedPort}"; $env:HTTP_PROXY="http://127.0.0.1:${mixedPort}"; $env:ALL_PROXY="socks5://127.0.0.1:${socksPort}"`;
    if (window.veilAPI) void window.veilAPI.copyText(cmd);
    else void navigator.clipboard?.writeText(cmd);
    soundEngine.playTick(1120);
    showToast(`PowerShell 代理命令 (端口 ${mixedPort}/${socksPort}) 已复制 ✓`);
  }, [mixedPort, socksPort, showToast]);

  const handlePingAll = useCallback(async () => {
    if (!window.veilAPI || pingTesting || nodes.length === 0) return;
    setPingTesting(true);
    soundEngine.playTick(980);
    showToast('正在通过 sing-box 真协议穿透实测所有节点真实往返延迟...');
    try {
      const rttMap = await window.veilAPI.pingNodesReal(nodes);
      const updated = nodes.map((n) => (n.id in rttMap ? { ...n, ping: rttMap[n.id] } : n));
      setNodes(updated);
      await persistVaultNodes(updated, subscriptions);
      const okCount = updated.filter((n) => n.ping > 0).length;
      showToast(`真协议延迟实测完成：${okCount}/${updated.length} 个节点可用 ✓`);
    } finally {
      setPingTesting(false);
    }
  }, [nodes, pingTesting, subscriptions, persistVaultNodes, showToast]);

  const handleImportedUrl = useCallback(
    async (url: string, name: string, imported: VpnNode[], msg: string) => {
      soundEngine.playConnected();
      const existing = subscriptions.find((s) => s.url === url);
      const subId = existing ? existing.id : `sub_${Date.now().toString(36)}`;
      const nowStr = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
      const nextSub: SubscriptionProfile = {
        id: subId,
        name,
        url,
        nodeCount: imported.length,
        updatedAt: nowStr
      };
      const nextSubs = [nextSub, ...subscriptions.filter((s) => s.id !== subId)];
      const tagged = imported.map((n, idx) => ({ ...n, id: `${subId}::${idx}::${n.id}` }));
      const kept = nodes.filter((n) => !n.id.startsWith(`${subId}::`));
      const merged = [...tagged, ...kept];
      setSubscriptions(nextSubs);
      setNodes(merged);
      const firstId = tagged[0]?.id;
      if (firstId) setActiveNodeId(firstId);
      await persistVaultNodes(merged, nextSubs, firstId);
      showToast(`${msg}（已 DPAPI 加密保存并同步至托盘）`);
    },
    [subscriptions, nodes, persistVaultNodes, showToast]
  );

  const handleImportedText = useCallback(
    async (imported: VpnNode[], msg: string) => {
      soundEngine.playConnected();
      const merged = [...imported, ...nodes];
      setNodes(merged);
      const firstId = imported[0]?.id;
      if (firstId) setActiveNodeId(firstId);
      await persistVaultNodes(merged, subscriptions, firstId);
      showToast(`${msg}（已 DPAPI 加密保存并同步至托盘）`);
    },
    [nodes, subscriptions, persistVaultNodes, showToast]
  );

  const handleRefreshSub = useCallback(
    async (sub: SubscriptionProfile) => {
      if (!window.veilAPI) return;
      setRefreshingSubId(sub.id);
      soundEngine.playTick(960);
      try {
        const res = await window.veilAPI.importFromUrl(sub.url);
        if (res.ok) {
          const nowStr = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
          const nextSubs = subscriptions.map((s) =>
            s.id === sub.id ? { ...s, nodeCount: res.nodes.length, updatedAt: nowStr } : s
          );
          const tagged = res.nodes.map((n, idx) => ({ ...n, id: `${sub.id}::${idx}::${n.id}` }));
          const kept = nodes.filter((n) => !n.id.startsWith(`${sub.id}::`));
          const merged = [...tagged, ...kept];
          setSubscriptions(nextSubs);
          setNodes(merged);
          await persistVaultNodes(merged, nextSubs);
          soundEngine.playConnected();
          showToast(`已刷新「${sub.name}」(${res.nodes.length} 个节点)`);
        } else {
          showToast(res.message);
        }
      } finally {
        setRefreshingSubId(null);
      }
    },
    [subscriptions, nodes, persistVaultNodes, showToast]
  );

  const handleRefreshAllSubs = useCallback(async () => {
    if (!window.veilAPI || subscriptions.length === 0) return;
    setRefreshingAllSubs(true);
    soundEngine.playTick(980);
    try {
      for (const sub of subscriptions) {
        await handleRefreshSub(sub);
      }
    } finally {
      setRefreshingAllSubs(false);
    }
  }, [subscriptions, handleRefreshSub]);

  const handleRemoveSub = useCallback(
    async (id: string) => {
      soundEngine.playTick(760);
      const nextSubs = subscriptions.filter((s) => s.id !== id);
      const kept = nodes.filter((n) => !n.id.startsWith(`${id}::`));
      setSubscriptions(nextSubs);
      setNodes(kept);
      await persistVaultNodes(kept, nextSubs);
      showToast('已删除该订阅及其关联节点');
    },
    [subscriptions, nodes, persistVaultNodes, showToast]
  );

  const handleToggleAutoStart = useCallback(async () => {
    soundEngine.playTick(900);
    const next = !autoStart;
    if (window.veilAPI) {
      const actual = await window.veilAPI.setAutoStart(next);
      setAutoStart(actual);
      showToast(actual ? '已开启 Windows 11 开机静默自启动' : '已关闭开机自启动');
    } else {
      setAutoStart(next);
    }
  }, [autoStart, showToast]);

  const handleCheckUpdates = useCallback(async () => {
    soundEngine.playTick(940);
    if (!window.veilAPI) return;
    const st = await window.veilAPI.checkForUpdates();
    setUpdateState(st);
    showToast(st.message);
  }, [showToast]);

  const applyAndPersistPolicies = useCallback(
    (patch: {
      security?: SecurityToggle[];
      autopilot?: AutoPilotRule[];
      splitApps?: SplitAppRule[];
      reloadKernel?: boolean;
    }) => {
      const nextSec = patch.security ?? security;
      const nextAp = patch.autopilot ?? autopilot;
      const nextSp = patch.splitApps ?? splitApps;

      if (patch.security) setSecurity(nextSec);
      if (patch.autopilot) setAutopilot(nextAp);
      if (patch.splitApps) setSplitApps(nextSp);

      void window.veilAPI?.updateVault({
        security: nextSec,
        autopilot: nextAp,
        splitApps: nextSp
      });

      if (patch.reloadKernel && status === 'connected' && activeNode) {
        showToast('策略已加密保存，正在热重载 sing-box 路由...');
        void connectWithNode(activeNode, {
          security: nextSec,
          autopilot: nextAp,
          splitApps: nextSp
        });
      }
    },
    [security, autopilot, splitApps, status, activeNode, connectWithNode, showToast]
  );

  const handleDroppedAppPaths = useCallback(
    async (droppedPaths: string[]) => {
      if (!window.veilAPI || droppedPaths.length === 0) return;
      const restrictRe = /香港|hong\s*kong|\bhk\b|澳门|macau|macao|中国大陆|俄罗斯|russia/i;
      const safeNodeId =
        nodes.find(
          (n) =>
            !['HK', 'MO', 'CN', 'RU', 'BY', 'IR', 'KP'].includes(n.code.toUpperCase()) &&
            !restrictRe.test(`${n.country} ${n.city}`)
        )?.id ?? null;

      const added: ProtectedAppItem[] = [];
      let lastErrMsg = '';

      for (const rawPath of droppedPaths) {
        const resolved = await window.veilAPI.resolveDroppedApp(rawPath);
        if (!resolved.ok || !resolved.exePath || !resolved.exeName) {
          lastErrMsg = resolved.message || '无法识别拖入的文件';
          continue;
        }
        if (protectedApps.some((a) => a.exePath.toLowerCase() === resolved.exePath!.toLowerCase())) {
          lastErrMsg = `「${resolved.name || resolved.exeName}」已在应用保险箱中`;
          continue;
        }
        const isBrowser = /^(chrome|msedge|brave|firefox|arc)\.exe$/i.test(resolved.exeName);
        const isShell = /^(powershell|pwsh|cmd|wt)\.exe$/i.test(resolved.exeName);
        added.push({
          id: `papp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          name: resolved.name || resolved.exeName,
          exePath: resolved.exePath,
          exeName: resolved.exeName,
          args: resolved.args,
          kind: isBrowser ? 'isolated-browser' : isShell ? 'ai-terminal' : 'electron-client',
          targetUrl: isBrowser ? 'https://claude.ai' : undefined,
          pinnedNodeId: safeNodeId,
          blockRestrictedRegions: true,
          guardWhenLocked: !isBrowser && !isShell,
          killOnDisconnect: true
        });
      }

      if (added.length > 0) {
        soundEngine.playConnected();
        const next = [...added, ...protectedApps];
        setProtectedApps(next);
        await window.veilAPI.updateVault({ protectedApps: next });
        setTab('vault');
        showToast(
          added.length === 1
            ? `已将「${added[0].name}」(${added[0].exeName}) 锁入 VEIL 保险箱 ✓`
            : `已将 ${added.length} 个客户端锁入 VEIL 保险箱 ✓`
        );
      } else if (lastErrMsg) {
        setTab('vault');
        soundEngine.playTick(760);
        showToast(lastErrMsg);
      }
    },
    [nodes, protectedApps, showToast]
  );

  // Subscribe to native preload-world drop capture (100% immune to contextBridge File handle loss!)
  useEffect(() => {
    if (!window.veilAPI) return;
    return window.veilAPI.onNativeFileDrop((paths) => {
      void handleDroppedAppPaths(paths);
    });
  }, [handleDroppedAppPaths]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        soundEngine.playTick(1020);
        setCmdkOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const cmdActions: CommandItem[] = useMemo(
    () => [
      {
        id: 'toggle-conn',
        label: status === 'connected' ? '断开当前 VPN 加密隧道' : '立即建立 VPN 加密隧道',
        hint: 'Power Toggle',
        run: () => void handleToggleConnect()
      },
      {
        id: 'fastest-node',
        label: '一键测速并连接最低延迟节点',
        hint: 'Smart Fastest',
        run: () => void handleSelectBestNodeAndConnect()
      },
      {
        id: 'open-vault',
        label: `打开应用保险箱 (${protectedApps.length} 个受保护客户端)`,
        hint: 'App Vault',
        run: () => setTab('vault')
      },
      {
        id: 'isolated-mode',
        label: '切换为「仅应用仓 (双VPN零冲突共存)」模式',
        hint: 'Dual VPN',
        run: () => {
          setTakeoverMode('isolated');
          void window.veilAPI?.updateVault({ takeoverMode: 'isolated' });
          if (status === 'connected' && activeNode) {
            void connectWithNode(activeNode, { takeoverMode: 'isolated' });
          }
          showToast('已切换为仅应用仓隔离模式：不干涉本机其他 VPN');
        }
      },
      {
        id: 'refresh-subs',
        label: `一键刷新全部已保存订阅 (${subscriptions.length})`,
        hint: 'Sync Nodes',
        run: () => void handleRefreshAllSubs()
      },
      {
        id: 'cycle-routing',
        label: `切换路由分流模式 (当前: ${routingMode.toUpperCase()})`,
        hint: 'Rule / Global / Direct',
        run: () => {
          const order: RoutingMode[] = ['rule', 'global', 'direct'];
          const next = order[(order.indexOf(routingMode) + 1) % order.length];
          setRoutingMode(next);
          void window.veilAPI?.updateVault({ routingMode: next });
          if (status === 'connected' && activeNode) {
            void connectWithNode(activeNode, { routingMode: next });
          }
          showToast(`已切换路由模式为：${next === 'rule' ? '智能分流' : next === 'global' ? '全局代理' : '全局直连'}`);
        }
      },
      {
        id: 'check-update',
        label: '检查 VEIL 客户端 GitHub Releases 新版本',
        hint: `v${updateState.currentVersion}`,
        run: () => {
          setTab('diagnostics');
          void handleCheckUpdates();
        }
      },
      {
        id: 'toggle-mh',
        label: multiHop ? '关闭 Multi-Hop 双重跳板' : '开启 Multi-Hop 双重跳板 (detour)',
        hint: '2x Relay',
        run: () => {
          const next = !multiHop;
          setMultiHop(next);
          void window.veilAPI?.updateVault({ multiHop: next });
          if (status === 'connected' && activeNode) {
            void connectWithNode(activeNode, { multiHop: next });
          }
          showToast(next ? '已开启双重跳板' : '已切换为单跳模式');
        }
      },
      {
        id: 'run-audit',
        label: '执行隧道实网出口与策略校验',
        hint: 'Diagnostics',
        run: () => {
          setTab('diagnostics');
          void handleRunAudit();
        }
      },
      {
        id: 'copy-env',
        label: `复制 PowerShell 终端代理环境变量 (:${mixedPort})`,
        hint: 'Clipboard',
        run: handleCopyProxyEnv
      },
      {
        id: 'toggle-proj',
        label: projection === 'globe' ? '切换地图为 2D 全景平面视图' : '切换地图为 3D 交互地球仪视图',
        hint: 'Spatial',
        run: () => {
          setProjection((p) => (p === 'globe' ? 'flat' : 'globe'));
          setTab('overview');
        }
      }
    ],
    [
      status,
      subscriptions.length,
      protectedApps.length,
      routingMode,
      updateState.currentVersion,
      multiHop,
      mixedPort,
      projection,
      activeNode,
      handleToggleConnect,
      handleSelectBestNodeAndConnect,
      handleRefreshAllSubs,
      handleCheckUpdates,
      handleRunAudit,
      handleCopyProxyEnv,
      connectWithNode,
      showToast
    ]
  );

  return (
    <div className="h-screen overflow-hidden flex flex-col relative">
      {/* Ambient Atmospheric Refraction Orbs */}
      <div aria-hidden="true" className="fixed inset-0 pointer-events-none overflow-hidden z-0">
        <div
          className="ambient-orb-1 absolute -top-24 -left-16 w-[450px] h-[450px] rounded-full opacity-25"
          style={{
            background: killSwitchTripped
              ? 'var(--error)'
              : status === 'connected'
              ? 'var(--success)'
              : status === 'connecting'
              ? 'var(--warning)'
              : 'var(--primary)'
          }}
        />
        <div
          className="ambient-orb-2 absolute top-1/3 -right-20 w-[490px] h-[490px] rounded-full opacity-20"
          style={{ background: 'var(--primary)' }}
        />
        <div
          className="ambient-orb-1 absolute -bottom-32 left-1/3 w-[380px] h-[380px] rounded-full opacity-15"
          style={{ background: 'var(--accent)' }}
        />
        <div className="noise-overlay absolute inset-0" />
      </div>

      {/* Fixed Top Window TitleBar */}
      <div className="relative z-30 shrink-0 px-3 md:px-4 pt-3 md:pt-4 pb-2">
        <div className="max-w-7xl mx-auto">
          <TitleBar
            tab={tab}
            onTabChange={(t) => {
              soundEngine.playTick(900);
              setTab(t);
            }}
            status={status}
            multiHop={multiHop}
            activeIp={activeIp}
            ipMasked={ipMasked}
            onToggleIpMask={() => {
              soundEngine.playTick(840);
              setIpMasked((v) => !v);
            }}
            soundEnabled={soundEnabled}
            onToggleSound={() => {
              const next = !soundEnabled;
              soundEngine.enabled = next;
              setSoundEnabled(next);
              if (next) soundEngine.playTick(1050);
              showToast(next ? '硬件触感微音效已开启' : '微音效已静音');
            }}
            lightMode={lightMode}
            onToggleTheme={() => {
              soundEngine.playTick(920);
              setLightMode((v) => !v);
            }}
            onOpenCmdk={() => {
              soundEngine.playTick(1020);
              setCmdkOpen(true);
            }}
            onOpenImport={() => {
              soundEngine.playTick(960);
              setImportOpen(true);
            }}
            capabilities={capabilities}
            nodeCount={nodes.length}
            vaultAppCount={protectedApps.length}
          />
        </div>
      </div>

      {/* Independent Scrollable Content Viewport */}
      <div className="relative z-10 flex-1 min-h-0 overflow-y-auto px-3 md:px-4 pt-1.5 pb-4">
        <div className="max-w-7xl mx-auto flex flex-col gap-3.5">
          {vaultWarning && (
            <div className="glass-surface rounded-2xl px-4 py-3 border-[var(--warning)] flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2.5">
                <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ background: 'var(--warning)' }} />
                <div>
                  <div className="font-semibold text-[var(--warning)]">凭据加密存储提示（已禁止静默明文落盘）</div>
                  <div className="text-[var(--muted-foreground)] mt-0.5">{vaultWarning}</div>
                </div>
              </div>
            </div>
          )}

          {killSwitchTripped && (
            <div className="glass-surface rounded-2xl px-4 py-3 border-[var(--error)] flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2.5">
                <span className="w-2.5 h-2.5 rounded-full" style={{ background: 'var(--error)', boxShadow: '0 0 10px var(--error)' }} />
                <div>
                  <div className="font-semibold text-[var(--error)]">系统代理断线锁已触发：内核意外退出，已保留失效代理地址</div>
                  <div className="text-[var(--muted-foreground)] mt-0.5">
                    仅覆盖遵循 Windows 系统代理（WinINet）的应用；直连进程不受此锁限制。可重连节点或手动恢复原代理设置。
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void window.veilAPI?.clearKillSwitch()}
                className="px-3.5 py-1.5 rounded-xl bg-[var(--error)] text-white font-semibold hover:opacity-90 cursor-pointer shrink-0"
              >
                解除网络锁并恢复本地网络
              </button>
            </div>
          )}

          {tab === 'overview' && (
            <main className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
              <PowerDial
                status={status}
                handshakeStep={handshakeStep}
                uptimeSeconds={uptimeSeconds}
                keyHash={KEY_HASHES[keyIdx % KEY_HASHES.length]}
                keyRotateSeconds={keyRotateSeconds}
                showSessionHash={showSessionHash}
                activeNode={activeNode}
                entryNode={entryNode}
                entryCandidates={nodes.slice(0, 10)}
                effectivePing={activeNode ? getEffectivePing(activeNode) : 0}
                routingMode={routingMode}
                takeoverMode={takeoverMode}
                multiHop={multiHop}
                blockedCount={blockedCount}
                netShieldRuleCount={netShieldRuleCount}
                mixedPort={mixedPort}
                capabilities={capabilities}
                lastError={lastError}
                onToggleConnect={() => void handleToggleConnect()}
                onChangeRoutingMode={(m) => {
                  soundEngine.playTick(900);
                  setRoutingMode(m);
                  void window.veilAPI?.updateVault({ routingMode: m });
                  if (status === 'connected' && activeNode) void connectWithNode(activeNode, { routingMode: m });
                }}
                onChangeTakeover={(m) => {
                  soundEngine.playTick(920);
                  setTakeoverMode(m);
                  void window.veilAPI?.updateVault({ takeoverMode: m });
                  if (status === 'connected' && activeNode) void connectWithNode(activeNode, { takeoverMode: m });
                }}
                onToggleMultiHop={() => {
                  soundEngine.playTick(880);
                  const next = !multiHop;
                  setMultiHop(next);
                  void window.veilAPI?.updateVault({ multiHop: next });
                  if (status === 'connected' && activeNode) void connectWithNode(activeNode, { multiHop: next });
                }}
                onChangeEntryNode={(id) => {
                  soundEngine.playTick(880);
                  setEntryNodeId(id);
                  void window.veilAPI?.updateVault({ entryNodeId: id });
                  if (status === 'connected' && activeNode && multiHop) {
                    void connectWithNode(activeNode, { multiHop: true });
                  }
                }}
                onOpenNodes={() => {
                  soundEngine.playTick(880);
                  setTab('nodes');
                }}
                onOpenImport={() => {
                  soundEngine.playTick(960);
                  setImportOpen(true);
                }}
                onOpenDiagnostics={() => {
                  soundEngine.playTick(920);
                  setTab('diagnostics');
                  void handleRunAudit();
                }}
                onRelaunchAdmin={() => {
                  void window.veilAPI?.relaunchElevated();
                }}
              />

              <section className="lg:col-span-8 flex flex-col gap-3">
                <SpatialGlobe
                  nodes={nodes}
                  activeNode={activeNode}
                  entryNode={entryNode}
                  multiHop={multiHop}
                  status={status}
                  projection={projection}
                  lightMode={lightMode}
                  onChangeProjection={(p) => {
                    soundEngine.playTick(940);
                    setProjection(p);
                  }}
                  onSelectNode={handleSelectNode}
                  onOpenImport={() => setImportOpen(true)}
                  getEffectivePing={getEffectivePing}
                />

                <TelemetrySpline
                  downHistory={downHistory}
                  upHistory={upHistory}
                  downSpeed={downSpeed}
                  upSpeed={upSpeed}
                  totalGB={totalGB}
                  effectivePing={activeNode ? getEffectivePing(activeNode) : 0}
                  activeJitter={liveJitter}
                  status={status}
                  speedTesting={speedTesting}
                  lightMode={lightMode}
                  onTriggerBurst={() => {
                    soundEngine.playTick(980);
                    if (!activeNode) {
                      setImportOpen(true);
                    } else if (status !== 'connected') {
                      void connectWithNode(activeNode);
                    } else {
                      void window.veilAPI?.triggerBurst();
                      showToast('正在经本地代理连接 Cloudflare 实测加密隧道吞吐带宽...');
                    }
                  }}
                />
              </section>
            </main>
          )}

          {tab === 'nodes' && (
            <NodesView
              nodes={nodes}
              activeNodeId={activeNode?.id ?? null}
              status={status}
              subscriptionCount={subscriptions.length}
              refreshingAllSubs={refreshingAllSubs}
              pingTesting={pingTesting}
              onSelectNode={handleSelectNode}
              onSelectFastest={() => void handleSelectBestNodeAndConnect()}
              onToggleFav={(id) => {
                soundEngine.playTick(1040);
                setNodes((prev) => {
                  const next = prev.map((n) => (n.id === id ? { ...n, fav: !n.fav } : n));
                  void persistVaultNodes(next, subscriptions);
                  return next;
                });
              }}
              onDeleteNode={(id) => {
                soundEngine.playTick(760);
                setNodes((prev) => {
                  const next = prev.filter((n) => n.id !== id);
                  const nextActive = activeNodeId === id ? next[0]?.id ?? null : activeNodeId;
                  setActiveNodeId(nextActive);
                  void persistVaultNodes(next, subscriptions, nextActive ?? undefined);
                  return next;
                });
                showToast('已删除该节点');
              }}
              onPingAll={() => void handlePingAll()}
              onRefreshAllSubs={() => void handleRefreshAllSubs()}
              onOpenImport={() => setImportOpen(true)}
              getEffectivePing={getEffectivePing}
            />
          )}

          {tab === 'vault' && (
            <AppVaultView
              apps={protectedApps}
              nodes={nodes}
              status={status}
              takeoverMode={takeoverMode}
              mixedPort={mixedPort}
              activeIp={activeIp}
              runtime={vaultRuntime}
              launchingAppId={launchingAppId}
              onChangeTakeover={(m) => {
                soundEngine.playTick(920);
                setTakeoverMode(m);
                void window.veilAPI?.updateVault({ takeoverMode: m });
                if (status === 'connected' && activeNode) {
                  void connectWithNode(activeNode, { takeoverMode: m });
                }
                showToast(
                  m === 'isolated'
                    ? '已开启双 VPN 共存隔离模式：不修改系统代理，仅保护保险箱客户端'
                    : m === 'tun'
                    ? '已切换为 TUN 虚拟网卡模式'
                    : '已切换为 Windows 系统代理模式'
                );
              }}
              onAddApp={(appSpec) => {
                soundEngine.playConnected();
                const newApp: ProtectedAppItem = {
                  ...appSpec,
                  id: `papp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`
                };
                const next = [newApp, ...protectedApps];
                setProtectedApps(next);
                void window.veilAPI?.updateVault({ protectedApps: next });
                showToast(`已将「${newApp.name}」锁入 VEIL 应用保险箱`);
              }}
              onUpdateApp={(id, patch) => {
                soundEngine.playTick(900);
                const next = protectedApps.map((a) => (a.id === id ? { ...a, ...patch } : a));
                setProtectedApps(next);
                void window.veilAPI?.updateVault({ protectedApps: next });
              }}
              onRemoveApp={(id) => {
                soundEngine.playTick(760);
                void window.veilAPI?.stopProtectedApp(id);
                const next = protectedApps.filter((a) => a.id !== id);
                setProtectedApps(next);
                void window.veilAPI?.updateVault({ protectedApps: next });
                showToast('已将该应用移出保险箱');
              }}
              onLaunchApp={async (id) => {
                if (!window.veilAPI) return;
                soundEngine.playStep(0);
                setLaunchingAppId(id);
                try {
                  const res = await window.veilAPI.launchProtectedApp(id);
                  if (res.ok) soundEngine.playConnected();
                  showToast(res.message);
                } finally {
                  setLaunchingAppId(null);
                }
              }}
              onStopApp={async (id) => {
                if (!window.veilAPI) return;
                soundEngine.playDisconnect();
                await window.veilAPI.stopProtectedApp(id);
                showToast('已紧急关闭该受保护客户端');
              }}
              onOpenImport={() => setImportOpen(true)}
            />
          )}

          {tab === 'security' && (
            <SecurityView
              autopilot={autopilot}
              security={security}
              splitApps={splitApps}
              takeoverMode={takeoverMode}
              wifiSsid={wifiSsid}
              wifiOpen={wifiOpen}
              autoStart={autoStart}
              encryptedVault={encryptedVault}
              vaultWarning={vaultWarning}
              onToggleAutoStart={() => void handleToggleAutoStart()}
              onToggleAutoPilot={(id) => {
                soundEngine.playTick(920);
                const next = autopilot.map((r) => (r.id === id ? { ...r, enabled: !r.enabled } : r));
                const affectsRouting = id === 'ai-route' || id === 'cn-direct';
                applyAndPersistPolicies({ autopilot: next, reloadKernel: affectsRouting });
              }}
              onToggleSecurity={(id) => {
                soundEngine.playTick(860);
                const next = security.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s));
                const affectsRouting = id === 'killswitch' || id === 'netshield' || id === 'lan';
                applyAndPersistPolicies({ security: next, reloadKernel: affectsRouting });
              }}
              onToggleSplitApp={(id) => {
                soundEngine.playTick(780);
                const next: SplitAppRule[] = splitApps.map((a) =>
                  a.id === id ? { ...a, mode: a.mode === 'proxy' ? 'bypass' : 'proxy' } : a
                );
                applyAndPersistPolicies({ splitApps: next, reloadKernel: true });
              }}
              onAddSplitApp={(name, executables, mode) => {
                soundEngine.playConnected();
                const newRule: SplitAppRule = {
                  id: `custom_${Date.now().toString(36)}`,
                  name,
                  proc: executables.join(', '),
                  executables,
                  mode
                };
                const next = [newRule, ...splitApps];
                applyAndPersistPolicies({ splitApps: next, reloadKernel: true });
                showToast(`已添加自定义分流进程：${name} (${executables.join(', ')})`);
              }}
              onRemoveSplitApp={(id) => {
                soundEngine.playTick(760);
                const next = splitApps.filter((a) => a.id !== id);
                applyAndPersistPolicies({ splitApps: next, reloadKernel: true });
                showToast('已移除自定义分流进程');
              }}
              onSimulateWifi={() => {
                setTab('overview');
                if (activeNode) {
                  const preferFastest = autopilot.find((r) => r.id === 'media-4k')?.enabled ?? false;
                  const target = preferFastest ? pickBestLatencyNode(nodes, activeNode) || activeNode : activeNode;
                  showToast('模拟开放热点检测：Auto-Pilot 已自动接管加密隧道');
                  void connectWithNode(target);
                } else {
                  showToast('请先导入真实节点以启用 Auto-Pilot 自动接管');
                  setImportOpen(true);
                }
              }}
            />
          )}

          {tab === 'diagnostics' && (
            <DiagnosticsView
              status={status}
              routingMode={routingMode}
              takeoverMode={takeoverMode}
              multiHop={multiHop}
              activeNode={activeNode}
              entryNode={entryNode}
              effectivePing={activeNode ? getEffectivePing(activeNode) : 0}
              activeIp={activeIp}
              mixedPort={mixedPort}
              socksPort={socksPort}
              capabilities={capabilities}
              auditItems={auditItems}
              auditLoading={auditLoading}
              updateState={updateState}
              onRunAudit={() => void handleRunAudit()}
              onCheckUpdates={() => void handleCheckUpdates()}
              onDownloadUpdate={() => void window.veilAPI?.downloadUpdate()}
              onInstallUpdate={() => void window.veilAPI?.installUpdate()}
              onCopyProxyEnv={handleCopyProxyEnv}
              onOpenBinFolder={() => void window.veilAPI?.openBinFolder()}
            />
          )}
        </div>
      </div>

      <CommandPalette
        open={cmdkOpen}
        onClose={() => setCmdkOpen(false)}
        nodes={nodes}
        actions={cmdActions}
        onSelectNode={handleSelectNode}
        getEffectivePing={getEffectivePing}
      />

      <SubscriptionModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        capabilities={capabilities}
        subscriptions={subscriptions}
        refreshingSubId={refreshingSubId}
        onImportedUrl={(u, n, list, m) => void handleImportedUrl(u, n, list, m)}
        onImportedText={(list, m) => void handleImportedText(list, m)}
        onRefreshSub={(sub) => void handleRefreshSub(sub)}
        onRemoveSub={(id) => void handleRemoveSub(id)}
        onOpenBinFolder={() => void window.veilAPI?.openBinFolder()}
      />

      {/* Frosted Toast Notification */}
      <div
        className={`pointer-events-none fixed bottom-5 right-5 z-50 transition-all duration-300 glass-hud rounded-xl px-4 py-2.5 text-xs font-medium flex items-center gap-2 ${
          toast ? 'opacity-100 translate-y-0' : 'opacity-0 translate-y-2'
        }`}
      >
        <span className="w-2 h-2 rounded-full" style={{ background: 'var(--success)' }} />
        <span>{toast ?? ''}</span>
      </div>
    </div>
  );
};

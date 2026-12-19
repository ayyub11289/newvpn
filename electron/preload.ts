import { contextBridge, ipcRenderer, webUtils } from 'electron';
import {
  AppVaultRuntimeState,
  ConnectRequest,
  CoreCapabilities,
  ImportResult,
  LaunchAppResult,
  LeakAuditItem,
  ProtectedAppCandidate,
  ResolvedDroppedApp,
  TakeoverMode,
  TelemetrySnapshot,
  UpdateState,
  VaultState
} from './types';

const veilAPI = {
  getCapabilities: (): Promise<CoreCapabilities> => ipcRenderer.invoke('core:capabilities'),
  getVault: (): Promise<VaultState> => ipcRenderer.invoke('vault:get'),
  updateVault: (patch: Partial<VaultState>): Promise<VaultState> => ipcRenderer.invoke('vault:update', patch),
  connect: (req: ConnectRequest): Promise<void> => ipcRenderer.invoke('tunnel:connect', req),
  disconnect: (): Promise<void> => ipcRenderer.invoke('tunnel:disconnect'),
  clearKillSwitch: (): Promise<void> => ipcRenderer.invoke('tunnel:clear-killswitch'),
  triggerBurst: (): Promise<void> => ipcRenderer.invoke('tunnel:burst'),
  importFromUrl: (url: string): Promise<ImportResult> => ipcRenderer.invoke('sub:import-url', url),
  importFromText: (text: string, label?: string): Promise<ImportResult> =>
    ipcRenderer.invoke('sub:import-text', text, label),
  runLeakAudit: (takeoverMode: TakeoverMode, netShield: boolean, killSwitch: boolean): Promise<LeakAuditItem[]> =>
    ipcRenderer.invoke('diag:leak-audit', takeoverMode, netShield, killSwitch),
  pingNode: (host: string, port: number): Promise<number> =>
    ipcRenderer.invoke('diag:ping-node', host, port),
  openBinFolder: (): Promise<void> => ipcRenderer.invoke('core:open-bin-dir'),
  relaunchElevated: (): Promise<boolean> => ipcRenderer.invoke('app:relaunch-admin'),
  copyText: (text: string): Promise<void> => ipcRenderer.invoke('app:copy-text', text),
  getAutoStart: (): Promise<boolean> => ipcRenderer.invoke('app:get-autostart'),
  setAutoStart: (enabled: boolean): Promise<boolean> => ipcRenderer.invoke('app:set-autostart', enabled),
  getUpdateState: (): Promise<UpdateState> => ipcRenderer.invoke('app:get-update-state'),
  checkForUpdates: (): Promise<UpdateState> => ipcRenderer.invoke('app:check-updates'),
  downloadUpdate: (): Promise<void> => ipcRenderer.invoke('app:download-update'),
  installUpdate: (): Promise<void> => ipcRenderer.invoke('app:install-update'),
  windowControl: (action: 'minimize' | 'maximize' | 'hide-to-tray' | 'show-main'): Promise<void> =>
    ipcRenderer.invoke('window:control', action),
  scanProtectedAppCandidates: (): Promise<ProtectedAppCandidate[]> =>
    ipcRenderer.invoke('appvault:scan-candidates'),
  pickProtectedAppExe: (): Promise<{ exePath: string; exeName: string; name: string } | null> =>
    ipcRenderer.invoke('appvault:pick-exe'),
  getDroppedFilePath: (file: File): string => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return (file as unknown as { path?: string }).path || '';
    }
  },
  resolveDroppedApp: (droppedPath: string): Promise<ResolvedDroppedApp> =>
    ipcRenderer.invoke('appvault:resolve-dropped', droppedPath),
  getAppVaultRuntime: (): Promise<AppVaultRuntimeState> =>
    ipcRenderer.invoke('appvault:get-runtime'),
  launchProtectedApp: (appId: string): Promise<LaunchAppResult> =>
    ipcRenderer.invoke('appvault:launch', appId),
  stopProtectedApp: (appId: string): Promise<void> =>
    ipcRenderer.invoke('appvault:stop', appId),
  onAppVaultRuntime: (cb: (state: AppVaultRuntimeState) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, st: AppVaultRuntimeState) => cb(st);
    ipcRenderer.on('appvault:runtime', handler);
    return () => ipcRenderer.removeListener('appvault:runtime', handler);
  },
  onTelemetry: (cb: (snap: TelemetrySnapshot) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, snap: TelemetrySnapshot) => cb(snap);
    ipcRenderer.on('tunnel:telemetry', handler);
    return () => ipcRenderer.removeListener('tunnel:telemetry', handler);
  },
  onVaultChanged: (cb: (vault: VaultState) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, vault: VaultState) => cb(vault);
    ipcRenderer.on('vault:changed', handler);
    return () => ipcRenderer.removeListener('vault:changed', handler);
  },
  onUpdateState: (cb: (state: UpdateState) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, st: UpdateState) => cb(st);
    ipcRenderer.on('app:update-state', handler);
    return () => ipcRenderer.removeListener('app:update-state', handler);
  },
  onQuickAction: (cb: (action: string) => void): (() => void) => {
    const handler = (_e: Electron.IpcRendererEvent, action: string) => cb(action);
    ipcRenderer.on('app:quick-action', handler);
    return () => ipcRenderer.removeListener('app:quick-action', handler);
  }
};

contextBridge.exposeInMainWorld('veilAPI', veilAPI);

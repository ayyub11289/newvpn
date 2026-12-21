/**
 * Security & Reliability Regression Test Suite for VEIL VPN.
 * Runs against compiled dist-electron/core modules and scripts/fetch-core.mjs.
 * Usage: npm run build && npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { computeFileSha256, PINNED_CORES, verifyFileSha256 } from './fetch-core.mjs';

const require = createRequire(import.meta.url);
const { SingBoxManager } = require('../dist-electron/core/singboxManager.js');
const {
  WinProxyGuard,
  ProxyOperationError,
  buildWinInetNotifyScript
} = require('../dist-electron/core/winProxyGuard.js');
const { SecureVault } = require('../dist-electron/core/secureVault.js');
const { redactSecrets } = require('../dist-electron/core/secretRedactor.js');
const {
  runRealLeakAudit,
  isValidHttps204Response,
  parseCloudflareTraceResponse
} = require('../dist-electron/core/leakAuditor.js');
const yaml = require('js-yaml');
const { validateSchema } = require('app-builder-lib/out/util/config/schemaValidator');
const electronBuilderSchema = require('app-builder-lib/scheme.json');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeChild() {
  const proc = new EventEmitter();
  proc.stdin = new PassThrough();
  proc.stderr = new PassThrough();
  proc.stdout = new PassThrough();
  proc.exitCode = null;
  proc.killed = false;
  proc.stdinChunks = [];
  proc.stdin.on('data', (c) => proc.stdinChunks.push(c.toString('utf8')));
  proc.kill = (sig = 'SIGTERM') => {
    if (proc.exitCode !== null) return false;
    proc.killed = true;
    proc.exitCode = 0;
    queueMicrotask(() => proc.emit('exit', 0, sig));
    return true;
  };
  return proc;
}

function makeRealNode(id = 'node-a') {
  return {
    id,
    code: 'JP',
    country: '日本',
    city: `节点-${id}`,
    host: '203.0.113.10',
    port: 443,
    asn: 'TestNet',
    ip: '203.0.113.10',
    lon: 139.7,
    lat: 35.7,
    ping: 45,
    load: 15,
    tags: ['asia'],
    fav: false,
    source: 'subscription',
    protocolType: 'vless',
    outbound: {
      type: 'vless',
      server: '203.0.113.10',
      server_port: 443,
      uuid: '11111111-2222-3333-4444-555555555555'
    }
  };
}

function makeConnectReq(node, overrides = {}) {
  return {
    node,
    multiHop: false,
    protocol: 'wireguard',
    takeoverMode: 'system-proxy',
    security: [
      { id: 'killswitch', title: 'KS', desc: '', enabled: true },
      { id: 'netshield', title: 'NS', desc: '', enabled: true },
      { id: 'lan', title: 'LAN', desc: '', enabled: true }
    ],
    autopilot: [{ id: 'cn-direct', title: 'CN', desc: '', enabled: true }],
    splitApps: [],
    ...overrides
  };
}

function makeMockRegistry(initial = { ProxyEnable: '0x0', ProxyServer: '', ProxyOverride: '' }) {
  const store = { ...initial };
  const writes = [];
  let notifyCount = 0;
  return {
    store,
    writes,
    get notifyCount() {
      return notifyCount;
    },
    ops(overrides = {}) {
      return {
        platform: 'win32',
        queryValue: async (k) => store[k] ?? '',
        setValue: async (k, _type, v) => {
          writes.push({ key: k, value: v });
          store[k] = k === 'ProxyEnable' ? (v === '1' ? '0x1' : '0x0') : v;
        },
        notifyWinInet: () => {
          notifyCount++;
        },
        checkAdmin: async () => false,
        ...overrides
      };
    }
  };
}

// ============================================================================
// 1. Protected Status, Explicit Demo Mode, Remote Probe & Race Safety
// ============================================================================

test('1a. Real node with missing sing-box.exe errors explicitly and never falls back to demo', async () => {
  const binDir = makeTempDir('veil-nobin-');
  const dataDir = makeTempDir('veil-data-');
  const events = [];
  const reg = makeMockRegistry();
  const guard = new WinProxyGuard(dataDir, reg.ops());
  const mgr = new SingBoxManager(binDir, dataDir, (s) => events.push(s), {
    proxyGuard: guard,
    disableTelemetryLoop: true
  });

  await mgr.connect(makeConnectReq(makeRealNode()));
  const snap = mgr.getSnapshot();

  assert.equal(snap.status, 'disconnected');
  assert.equal(snap.engineMode, 'live');
  assert.match(snap.error || '', /sing-box\.exe/);
  assert.equal(events.some((e) => e.status === 'connected'), false);
  assert.equal(reg.writes.length, 0);

  fs.rmSync(binDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('1b. Demo node requires explicitDemo=true; unflagged demo node is rejected', async () => {
  const binDir = makeTempDir('veil-bin-');
  const dataDir = makeTempDir('veil-data-');
  const guard = new WinProxyGuard(dataDir, makeMockRegistry().ops());
  const mgr = new SingBoxManager(binDir, dataDir, () => {}, {
    proxyGuard: guard,
    disableTelemetryLoop: true
  });

  const demoNode = { ...makeRealNode('demo-1'), source: 'demo', protocolType: 'demo', outbound: undefined };
  await mgr.connect(makeConnectReq(demoNode));
  assert.equal(mgr.getSnapshot().status, 'disconnected');
  assert.match(mgr.getSnapshot().error || '', /演示节点|显式/);

  await mgr.connect(makeConnectReq(demoNode, { explicitDemo: true }));
  assert.equal(mgr.getSnapshot().engineMode, 'demo');
  assert.equal(mgr.getSnapshot().status, 'connecting');
  await mgr.disconnect();

  fs.rmSync(binDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('1c. Local port listening but remote probe fails -> stays disconnected, does NOT enable proxy', async () => {
  const binDir = makeTempDir('veil-bin-');
  const dataDir = makeTempDir('veil-data-');
  const reg = makeMockRegistry();
  const guard = new WinProxyGuard(dataDir, reg.ops());
  let spawnedChild = null;
  let spawnedArgs = null;

  const mgr = new SingBoxManager(binDir, dataDir, () => {}, {
    proxyGuard: guard,
    disableTelemetryLoop: true,
    pickPorts: async () => ({ mixedPort: 17890, socksPort: 17891, clashApiPort: 19190 }),
    validateConfigStdin: async () => ({ ok: true }),
    spawnProcess: (_bin, args) => {
      spawnedArgs = args;
      spawnedChild = makeFakeChild();
      return spawnedChild;
    },
    waitForPortListening: async () => true,
    verifyRemoteReachability: async () => ({ ok: false, reason: '经代理访问 1.1.1.1 超时' })
  });

  await mgr.connect(makeConnectReq(makeRealNode()));
  const snap = mgr.getSnapshot();

  assert.deepEqual(spawnedArgs, ['run', '--disable-color', '-c', 'stdin']);
  assert.equal(snap.status, 'disconnected');
  assert.match(snap.error || '', /远端连通性探测失败/);
  assert.equal(spawnedChild.killed, true);
  assert.equal(reg.writes.length, 0, 'System proxy must not be enabled when remote probe fails');
  assert.equal(fs.existsSync(path.join(dataDir, 'sing-box.runtime.json')), false, 'No runtime config file on disk');

  fs.rmSync(binDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('1d. Successful stdin config + remote reachability -> transitions to connected with verified exit IP', async () => {
  const binDir = makeTempDir('veil-bin-');
  const dataDir = makeTempDir('veil-data-');
  const reg = makeMockRegistry();
  const guard = new WinProxyGuard(dataDir, reg.ops());
  let child = null;

  const mgr = new SingBoxManager(binDir, dataDir, () => {}, {
    proxyGuard: guard,
    disableTelemetryLoop: true,
    pickPorts: async () => ({ mixedPort: 17890, socksPort: 17891, clashApiPort: 19190 }),
    validateConfigStdin: async (_bin, cfgJson) => {
      assert.ok(cfgJson.includes('"11111111-2222-3333-4444-555555555555"'));
      return { ok: true };
    },
    spawnProcess: () => {
      child = makeFakeChild();
      return child;
    },
    waitForPortListening: async () => true,
    verifyRemoteReachability: async () => ({ ok: true, exitIp: '198.51.100.77', latencyMs: 32 })
  });

  await mgr.connect(makeConnectReq(makeRealNode()));
  const snap = mgr.getSnapshot();

  assert.equal(snap.status, 'connected');
  assert.equal(snap.activeIp, '198.51.100.77');
  assert.equal(reg.store.ProxyEnable, '0x1');
  assert.equal(reg.store.ProxyServer, '127.0.0.1:17890');
  assert.ok(child.stdinChunks.join('').includes('"mixed-in"'));
  assert.equal(fs.existsSync(path.join(dataDir, 'sing-box.runtime.json')), false);

  await mgr.disconnect();
  assert.equal(reg.store.ProxyEnable, '0x0');

  fs.rmSync(binDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('1e. Cancel (disconnect) during in-flight remote probe aborts cleanly and never becomes connected', async () => {
  const binDir = makeTempDir('veil-bin-');
  const dataDir = makeTempDir('veil-data-');
  const reg = makeMockRegistry();
  const guard = new WinProxyGuard(dataDir, reg.ops());
  let resolveProbe = null;
  let probeAborted = false;

  const mgr = new SingBoxManager(binDir, dataDir, () => {}, {
    proxyGuard: guard,
    disableTelemetryLoop: true,
    pickPorts: async () => ({ mixedPort: 17890, socksPort: 17891, clashApiPort: 19190 }),
    validateConfigStdin: async () => ({ ok: true }),
    spawnProcess: () => makeFakeChild(),
    waitForPortListening: async () => true,
    verifyRemoteReachability: (_port, signal) =>
      new Promise((resolve) => {
        signal.addEventListener('abort', () => {
          probeAborted = true;
        });
        resolveProbe = resolve;
      })
  });

  const connectPromise = mgr.connect(makeConnectReq(makeRealNode()));
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(mgr.getSnapshot().status, 'connecting');

  await mgr.disconnect();
  assert.equal(probeAborted, true);

  // Even if stale probe resolves ok afterwards, status must remain disconnected
  resolveProbe({ ok: true, exitIp: '198.51.100.99' });
  await connectPromise;
  assert.equal(mgr.getSnapshot().status, 'disconnected');
  assert.equal(reg.store.ProxyEnable, '0x0');

  fs.rmSync(binDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('1f. Rapid node switch (A -> B): stale probe and stale exit from A cannot overwrite B', async () => {
  const binDir = makeTempDir('veil-bin-');
  const dataDir = makeTempDir('veil-data-');
  const reg = makeMockRegistry();
  const guard = new WinProxyGuard(dataDir, reg.ops());
  const children = [];
  let resolveProbeA = null;

  const mgr = new SingBoxManager(binDir, dataDir, () => {}, {
    proxyGuard: guard,
    disableTelemetryLoop: true,
    pickPorts: async () => ({ mixedPort: 17890, socksPort: 17891, clashApiPort: 19190 }),
    validateConfigStdin: async () => ({ ok: true }),
    spawnProcess: () => {
      const c = makeFakeChild();
      children.push(c);
      return c;
    },
    waitForPortListening: async () => true,
    verifyRemoteReachability: () => {
      if (children.length === 1) {
        return new Promise((resolve) => {
          resolveProbeA = resolve;
        });
      }
      return Promise.resolve({ ok: true, exitIp: '198.51.100.200' });
    }
  });

  const pA = mgr.connect(makeConnectReq(makeRealNode('node-A')));
  await new Promise((r) => setTimeout(r, 25));

  // Rapidly switch to Node B while A is still probing
  const pB = mgr.connect(makeConnectReq(makeRealNode('node-B')));
  await pB;
  assert.equal(mgr.getSnapshot().status, 'connected');
  assert.equal(mgr.getSnapshot().activeNodeId, 'node-B');
  assert.equal(mgr.getSnapshot().activeIp, '198.51.100.200');

  // Now simulate stale failure from A's probe AND delayed exit event from child A
  resolveProbeA({ ok: false, reason: 'stale A failure' });
  children[0].emit('exit', 1, null);
  await pA;

  assert.equal(mgr.getSnapshot().status, 'connected');
  assert.equal(mgr.getSnapshot().activeNodeId, 'node-B');
  assert.equal(mgr.getSnapshot().error, undefined);
  assert.equal(reg.store.ProxyEnable, '0x1');

  await mgr.disconnect();
  fs.rmSync(binDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('1g. Unexpected crash while connected: system-proxy trips Kill Switch; TUN honestly reports no independent OS block', async () => {
  const binDir = makeTempDir('veil-bin-');
  const dataDir = makeTempDir('veil-data-');
  const reg = makeMockRegistry();
  const guard = new WinProxyGuard(dataDir, reg.ops());
  let currentChild = null;

  const mgr = new SingBoxManager(binDir, dataDir, () => {}, {
    proxyGuard: guard,
    disableTelemetryLoop: true,
    pickPorts: async () => ({ mixedPort: 17890, socksPort: 17891, clashApiPort: 19190 }),
    validateConfigStdin: async () => ({ ok: true }),
    spawnProcess: () => {
      currentChild = makeFakeChild();
      return currentChild;
    },
    waitForPortListening: async () => true,
    verifyRemoteReachability: async () => ({ ok: true, exitIp: '198.51.100.55' })
  });

  // System proxy crash -> Kill Switch tripped, dead proxy held
  await mgr.connect(makeConnectReq(makeRealNode('sys-node'), { takeoverMode: 'system-proxy' }));
  currentChild.exitCode = 1;
  currentChild.emit('exit', 1, null);
  assert.equal(mgr.getSnapshot().status, 'disconnected');
  assert.equal(mgr.getSnapshot().killSwitchTripped, true);
  assert.equal(reg.store.ProxyEnable, '0x1', 'Proxy remains locked until user clears Kill Switch');

  const clearRes = await mgr.clearKillSwitchAndRestore();
  assert.equal(clearRes.ok, true);
  assert.equal(reg.store.ProxyEnable, '0x0');

  // TUN crash -> does NOT falsely claim OS firewall kill-switch is blocking traffic
  await mgr.connect(makeConnectReq(makeRealNode('tun-node'), { takeoverMode: 'tun' }));
  currentChild.exitCode = 1;
  currentChild.emit('exit', 1, null);
  assert.equal(mgr.getSnapshot().status, 'disconnected');
  assert.equal(mgr.getSnapshot().killSwitchTripped, false);
  assert.match(mgr.getSnapshot().error || '', /strict_route.*无独立系统防火墙阻断/);

  fs.rmSync(binDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('1h. Strict HTTPS reachability parsers reject 302 redirects, 200 HTML portals, and malformed Trace responses', () => {
  assert.equal(isValidHttps204Response('HTTP/1.1 204 No Content\r\nContent-Length: 0\r\n\r\n').ok, true);
  assert.equal(isValidHttps204Response('HTTP/1.1 302 Found\r\nLocation: http://portal.local/\r\n\r\n').ok, false);
  assert.equal(isValidHttps204Response('HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\n<html>login</html>').ok, false);
  assert.equal(isValidHttps204Response('HTTP/1.1 204 No Content\r\n\r\nunexpected-body').ok, false);
  assert.equal(isValidHttps204Response('GARBAGE').ok, false);

  const goodTrace = parseCloudflareTraceResponse(
    'HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\nfl=123f45\nh=1.1.1.1\nip=198.51.100.42\nts=1700000000.000\n'
  );
  assert.equal(goodTrace.ok, true);
  assert.equal(goodTrace.exitIp, '198.51.100.42');

  assert.equal(
    parseCloudflareTraceResponse('HTTP/1.1 302 Found\r\nLocation: https://evil.example/\r\n\r\nip=1.2.3.4\nts=1\n').ok,
    false
  );
  assert.equal(
    parseCloudflareTraceResponse('HTTP/1.1 200 OK\r\n\r\n<html>captive portal</html>').ok,
    false
  );
});

// ============================================================================
// 2. Windows System Proxy Rollback, WinINet Script Quoting & Honest Audit
// ============================================================================

test('2a. WinProxyGuard rolls back immediately when a partial registry write fails and reports success', async () => {
  const dataDir = makeTempDir('veil-proxy-');
  const reg = makeMockRegistry({
    ProxyEnable: '0x1',
    ProxyServer: '10.0.0.2:8080',
    ProxyOverride: 'intranet.local;<local>'
  });
  let failedOnce = false;

  const guard = new WinProxyGuard(
    dataDir,
    reg.ops({
      setValue: async (k, _type, v) => {
        if (!failedOnce && k === 'ProxyEnable' && v === '1') {
          failedOnce = true;
          throw new Error('Access is denied on ProxyEnable');
        }
        reg.writes.push({ key: k, value: v });
        reg.store[k] = k === 'ProxyEnable' ? (v === '1' ? '0x1' : '0x0') : v;
      }
    })
  );

  await assert.rejects(
    () => guard.enableSystemProxy(7890),
    (err) => {
      assert.ok(err instanceof ProxyOperationError);
      assert.equal(err.rollbackAttempted, true);
      assert.equal(err.rollbackSucceeded, true);
      assert.match(err.message, /已自动恢复原系统代理设置/);
      return true;
    }
  );

  assert.equal(reg.store.ProxyEnable, '0x1');
  assert.equal(reg.store.ProxyServer, '10.0.0.2:8080');
  assert.equal(reg.store.ProxyOverride, 'intranet.local;<local>');
  assert.equal(fs.existsSync(guard.getBackupFilePath()), false);

  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('2e. WinProxyGuard recoverIfDirty restores crashed session proxy and deletes backup only on success', async () => {
  const dataDir = makeTempDir('veil-recover-');
  const reg = makeMockRegistry({ ProxyEnable: '0x1', ProxyServer: '127.0.0.1:7890', ProxyOverride: '<local>' });
  const guard = new WinProxyGuard(dataDir, reg.ops());

  fs.writeFileSync(
    guard.getBackupFilePath(),
    JSON.stringify({ proxyEnable: 0, proxyServer: '', proxyOverride: '', appliedByVeil: true })
  );

  const res = await guard.recoverIfDirty();
  assert.equal(res.ok, true);
  assert.equal(res.restored, true);
  assert.equal(reg.store.ProxyEnable, '0x0');
  assert.equal(reg.store.ProxyServer, '');
  assert.equal(fs.existsSync(guard.getBackupFilePath()), false);

  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('2b. WinProxyGuard explicitly reports rollback failure and retains backup file when restore also fails', async () => {
  const dataDir = makeTempDir('veil-proxy-fail-');
  const reg = makeMockRegistry({ ProxyEnable: '0x0', ProxyServer: '', ProxyOverride: '' });
  let failAll = false;

  const guard = new WinProxyGuard(
    dataDir,
    reg.ops({
      setValue: async (k, _type, v) => {
        if (k === 'ProxyOverride') {
          failAll = true;
          throw new Error('Registry locked');
        }
        if (failAll) {
          throw new Error('Restore write blocked');
        }
        reg.store[k] = v;
      }
    })
  );

  await assert.rejects(
    () => guard.enableSystemProxy(7890),
    (err) => {
      assert.ok(err instanceof ProxyOperationError);
      assert.equal(err.rollbackAttempted, true);
      assert.equal(err.rollbackSucceeded, false);
      assert.match(err.message, /自动恢复原代理设置失败/);
      return true;
    }
  );

  assert.equal(fs.existsSync(guard.getBackupFilePath()), true, 'Backup retained for next-startup recovery');

  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('2f. Cancel (disconnect) while enableSystemProxy is mid-write never leaves a stale local proxy behind', async () => {
  const binDir = makeTempDir('veil-bin-');
  const dataDir = makeTempDir('veil-race-proxy-');
  const reg = makeMockRegistry({ ProxyEnable: '0x0', ProxyServer: '', ProxyOverride: '' });
  let releaseSecondWrite = null;
  let reachedSecondWrite = null;
  const reachedPromise = new Promise((r) => {
    reachedSecondWrite = r;
  });

  const guard = new WinProxyGuard(
    dataDir,
    reg.ops({
      setValue: async (k, _type, v) => {
        if (k === 'ProxyOverride' && v.includes('172.16.*')) {
          reachedSecondWrite();
          await new Promise((resolve) => {
            releaseSecondWrite = resolve;
          });
        }
        reg.writes.push({ key: k, value: v });
        reg.store[k] = k === 'ProxyEnable' ? (v === '1' ? '0x1' : '0x0') : v;
      }
    })
  );

  const mgr = new SingBoxManager(binDir, dataDir, () => {}, {
    proxyGuard: guard,
    disableTelemetryLoop: true,
    pickPorts: async () => ({ mixedPort: 17890, socksPort: 17891, clashApiPort: 19190 }),
    validateConfigStdin: async () => ({ ok: true }),
    spawnProcess: () => makeFakeChild(),
    waitForPortListening: async () => true,
    verifyRemoteReachability: async () => ({ ok: true, exitIp: '198.51.100.88' })
  });

  const connectPromise = mgr.connect(makeConnectReq(makeRealNode('race-node')));
  await reachedPromise;

  // User clicks disconnect RIGHT in the middle of writing Windows registry proxy settings
  const disconnectPromise = mgr.disconnect();
  releaseSecondWrite();

  await Promise.all([connectPromise, disconnectPromise]);

  assert.equal(mgr.getSnapshot().status, 'disconnected');
  assert.equal(reg.store.ProxyEnable, '0x0', 'ProxyEnable must be restored to 0');
  assert.equal(reg.store.ProxyServer, '', 'Dead local proxy port must NOT be left behind');
  assert.equal(fs.existsSync(guard.getBackupFilePath()), false);

  fs.rmSync(binDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('2g. WinProxyGuard serializes concurrent enableSystemProxy + disableSystemProxy even without AbortSignal', async () => {
  const dataDir = makeTempDir('veil-serial-proxy-');
  const reg = makeMockRegistry({ ProxyEnable: '0x0', ProxyServer: '', ProxyOverride: '' });
  let releaseWrite = null;
  let enteredWrite = null;
  const entered = new Promise((r) => {
    enteredWrite = r;
  });

  const guard = new WinProxyGuard(
    dataDir,
    reg.ops({
      setValue: async (k, _type, v) => {
        if (k === 'ProxyServer' && v === '127.0.0.1:7890') {
          enteredWrite();
          await new Promise((r) => {
            releaseWrite = r;
          });
        }
        reg.writes.push({ key: k, value: v });
        reg.store[k] = k === 'ProxyEnable' ? (v === '1' ? '0x1' : '0x0') : v;
      }
    })
  );

  const enableP = guard.enableSystemProxy(7890);
  await entered;
  const disableP = guard.disableSystemProxy();
  releaseWrite();

  await enableP;
  const disableRes = await disableP;

  assert.equal(disableRes.ok, true);
  assert.equal(disableRes.restored, true);
  assert.equal(reg.store.ProxyEnable, '0x0');
  assert.equal(reg.store.ProxyServer, '');
  assert.equal(fs.existsSync(guard.getBackupFilePath()), false);

  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('2c. WinINet PowerShell notify script has valid single-quoted C# signature and executes on Windows', () => {
  const script = buildWinInetNotifyScript();
  assert.equal(script.includes('\\"'), false, 'Must not contain invalid PowerShell backslash-escaped quotes');
  assert.ok(script.includes(`'[DllImport("wininet.dll")]`));

  if (process.platform === 'win32') {
    execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: 15000 }
    );
  }
});

test('2d. Leak audit distinguishes live-probe vs config-only and never marks config-only as verified', async () => {
  const items = await runRealLeakAudit({
    connected: true,
    engineMode: 'live',
    takeoverMode: 'tun',
    netShieldEnabled: true,
    killSwitchEnabled: true,
    mixedPort: 65500, // unused port so probe finishes fast
    clashApiPort: 65501
  });

  const tunnel = items.find((i) => i.id === 'tunnel-probe');
  const ks = items.find((i) => i.id === 'killswitch-scope');
  const ns = items.find((i) => i.id === 'policy-shield');

  assert.equal(tunnel.checkType, 'live-probe');
  assert.equal(ks.checkType, 'config-only');
  assert.equal(ks.verified, false);
  assert.match(ks.detail, /不提供独立于内核的系统防火墙阻断/);
  assert.equal(ns.checkType, 'config-only');
  assert.equal(ns.verified, false);
});

// ============================================================================
// 3. Credential Protection, DPAPI Migration & Secret Redaction
// ============================================================================

test('3a. SecureVault encrypts as VEIL1, migrates legacy VEIL0, and preserves subscriptions & nodes', () => {
  const dataDir = makeTempDir('veil-vault-');
  const fakeCrypto = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(Buffer.from(s, 'utf8').toString('base64'), 'ascii'),
    decryptString: (b) => Buffer.from(b.toString('ascii'), 'base64').toString('utf8')
  };

  // Seed a legacy VEIL0 plaintext file to verify migration preserves user data
  const legacyPayload = {
    customNodes: [makeRealNode('existing-1')],
    subscriptions: [{ id: 'sub1', name: 'MySub', url: 'https://sub.example/api?token=SUPERSECRET', nodeCount: 1, updatedAt: '12:00' }],
    activeNodeId: 'existing-1'
  };
  fs.writeFileSync(
    path.join(dataDir, 'vault.enc'),
    Buffer.concat([Buffer.from('VEIL0', 'ascii'), Buffer.from(JSON.stringify(legacyPayload), 'utf8')])
  );

  const vault = new SecureVault(dataDir, fakeCrypto);
  assert.equal(vault.getState().encryptedAtRest, true);
  assert.equal(vault.getState().storageWarning, undefined);
  assert.equal(vault.getState().customNodes.length, 1);
  assert.equal(vault.getState().subscriptions[0].url, 'https://sub.example/api?token=SUPERSECRET');

  // File on disk must now be upgraded to VEIL1 and must NOT contain plaintext token
  const rawDisk = fs.readFileSync(path.join(dataDir, 'vault.enc'));
  assert.equal(rawDisk.subarray(0, 5).toString('ascii'), 'VEIL1');
  assert.equal(rawDisk.toString('utf8').includes('SUPERSECRET'), false);

  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('3b. SecureVault refuses silent plaintext write when DPAPI encryption is unavailable', () => {
  const dataDir = makeTempDir('veil-vault-noenc-');
  const unavailableCrypto = {
    isEncryptionAvailable: () => false,
    encryptString: () => {
      throw new Error('unavailable');
    },
    decryptString: () => {
      throw new Error('unavailable');
    }
  };

  const vault = new SecureVault(dataDir, unavailableCrypto);
  const updated = vault.update({
    customNodes: [makeRealNode('secret-node')],
    subscriptions: [{ id: 's1', name: 'Sub', url: 'https://sub.example/?token=TOPSECRET999', nodeCount: 1, updatedAt: '12:00' }]
  });

  assert.equal(updated.encryptedAtRest, false);
  assert.ok(updated.storageWarning && updated.storageWarning.includes('不会以明文写入磁盘'));
  assert.equal(fs.existsSync(path.join(dataDir, 'vault.enc')), false, 'Must NOT silently write plaintext vault.enc');

  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('3c. redactSecrets strips subscription tokens, UUIDs, passwords, and WireGuard private keys', () => {
  const sample =
    '\u001b[31mFATAL\u001b[0m fetch https://user:pw@sub.example/link?token=abc123&obfs-password=xyz ' +
    'vless://11111111-2222-3333-4444-555555555555@1.2.3.4:443 ' +
    'PrivateKey = WGPRIVATEKEYBASE64= {"private_key":"WG2","password":"PASS2"}';

  const redacted = redactSecrets(sample);
  assert.equal(redacted.includes('\u001b['), false);
  assert.equal(redacted.includes('abc123'), false);
  assert.equal(redacted.includes('xyz'), false);
  assert.equal(redacted.includes('11111111-2222'), false);
  assert.equal(redacted.includes('WGPRIVATEKEYBASE64'), false);
  assert.equal(redacted.includes('WG2'), false);
  assert.equal(redacted.includes('PASS2'), false);
});

// ============================================================================
// 4. Supply-Chain SHA-256 Verification
// ============================================================================

test('4a. Core SHA-256 verifier accepts exact digest and aborts on tampered file', () => {
  const tmpDir = makeTempDir('veil-hash-');
  const f = path.join(tmpDir, 'sample.bin');
  fs.writeFileSync(f, 'veil-binary-payload');
  const realHash = computeFileSha256(f);

  assert.equal(verifyFileSha256(f, realHash, 'sample.bin'), realHash);
  assert.throws(
    () => verifyFileSha256(f, '0'.repeat(64), 'tampered.bin'),
    /SHA-256 verification FAILED/
  );

  // Also verify local pinned binaries if present in resources/bin/
  const sb = path.resolve('resources/bin/sing-box.exe');
  if (fs.existsSync(sb)) {
    verifyFileSha256(sb, PINNED_CORES.singBox.binarySha256, 'resources/bin/sing-box.exe');
    // Verify real sing-box binary validates config via stdin without writing any file to disk
    const sampleCfg = JSON.stringify({
      log: { level: 'warn' },
      inbounds: [{ type: 'mixed', tag: 'm', listen: '127.0.0.1', listen_port: 27999 }],
      outbounds: [{ type: 'direct', tag: 'direct' }]
    });
    execFileSync(sb, ['check', '--disable-color', '-c', 'stdin'], {
      input: sampleCfg,
      windowsHide: true,
      timeout: 5000
    });
  }
  const wt = path.resolve('resources/bin/wintun.dll');
  if (fs.existsSync(wt)) {
    verifyFileSha256(wt, PINNED_CORES.wintun.binarySha256, 'resources/bin/wintun.dll');
  }

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('4b. electron-builder.yml and CI signtoolOptions override pass electron-builder 26 schema validation', () => {
  const rawYml = fs.readFileSync(path.resolve('electron-builder.yml'), 'utf8');
  const cfg = yaml.load(rawYml);
  assert.doesNotThrow(() => {
    validateSchema(electronBuilderSchema, cfg);
  });

  // Also verify CI override shape (-c.win.signtoolOptions.publisherName=...)
  const withCiOverride = {
    ...cfg,
    win: {
      ...cfg.win,
      verifyUpdateCodeSignature: true,
      signtoolOptions: {
        ...cfg.win.signtoolOptions,
        publisherName: 'ACME Security Corp'
      }
    }
  };
  assert.doesNotThrow(() => {
    validateSchema(electronBuilderSchema, withCiOverride);
  });
});

// ============================================================================
// 5. Clash YAML Reality/WS/gRPC Parsing, 3-Mode Routing & Policy Vault Persistence
// ============================================================================

test('5a. Subscription parser supports Clash YAML VLESS Reality, VMess WS, Trojan gRPC, WireGuard reserved, and legacy SS Base64', () => {
  const { parseSubscriptionContent } = require('../dist-electron/core/subscriptionParser.js');
  const clashRaw = `
proxies:
  - name: 东京 VLESS Reality
    type: vless
    server: jp-reality.example.com
    port: 443
    uuid: 11111111-2222-3333-4444-555555555555
    tls: true
    servername: www.microsoft.com
    flow: xtls-rprx-vision
    client-fingerprint: firefox
    packet-encoding: xudp
    reality-opts:
      public-key: TEST_REALITY_PUBLIC_KEY_123
      short-id: a1b2c3d4
  - name: 洛杉矶 VMess WS
    type: vmess
    server: lax-ws.example.com
    port: 8443
    uuid: 99999999-8888-7777-6666-555555555555
    alterId: 0
    cipher: auto
    tls: true
    servername: cdn.example.com
    network: ws
    ws-opts:
      path: /v2ray
      headers:
        Host: cdn.example.com
  - name: 香港 Trojan gRPC
    type: trojan
    server: hk-grpc.example.com
    port: 443
    password: trojan-secret-pw
    sni: hk-grpc.example.com
    network: grpc
    grpc-opts:
      grpc-service-name: gunService
  - name: WARP WireGuard
    type: wireguard
    server: 162.159.192.1
    port: 2408
    ip: 172.16.0.2
    private-key: AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=
    public-key: BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=
    reserved: [12, 34, 56]
`;

  const parsed = parseSubscriptionContent(clashRaw);
  assert.equal(parsed.length, 4);

  const vless = parsed[0];
  assert.equal(vless.protocolType, 'vless');
  assert.equal(vless.outbound.flow, 'xtls-rprx-vision');
  assert.equal(vless.outbound.packet_encoding, 'xudp');
  assert.equal(vless.outbound.tls.utls.fingerprint, 'firefox');
  assert.equal(vless.outbound.tls.reality.public_key, 'TEST_REALITY_PUBLIC_KEY_123');
  assert.equal(vless.outbound.tls.reality.short_id, 'a1b2c3d4');

  const vmess = parsed[1];
  assert.equal(vmess.protocolType, 'vmess');
  assert.equal(vmess.outbound.transport.type, 'ws');
  assert.equal(vmess.outbound.transport.path, '/v2ray');
  assert.equal(vmess.outbound.transport.headers.Host, 'cdn.example.com');

  const trojan = parsed[2];
  assert.equal(trojan.protocolType, 'trojan');
  assert.equal(trojan.outbound.transport.type, 'grpc');
  assert.equal(trojan.outbound.transport.service_name, 'gunService');

  const wg = parsed[3];
  assert.equal(wg.protocolType, 'wireguard');
  assert.deepEqual(wg.outbound.peers[0].reserved, [12, 34, 56]);

  // Legacy full-base64 ss:// URI
  const legacySsRaw = 'ss://' + Buffer.from('aes-256-gcm:myStrongPass@198.51.100.22:8388').toString('base64') + '#SG-LegacySS';
  const ssNodes = parseSubscriptionContent(legacySsRaw);
  assert.equal(ssNodes.length, 1);
  assert.equal(ssNodes[0].outbound.method, 'aes-256-gcm');
  assert.equal(ssNodes[0].outbound.password, 'myStrongPass');
  assert.equal(ssNodes[0].port, 8388);
});

test('5b. buildSingBoxConfig supports rule / global / direct routing modes and dynamic telemetry ports', async () => {
  const { buildSingBoxConfig, NETSHIELD_BLOCKED_DOMAINS } = require('../dist-electron/core/configBuilder.js');
  const node = makeRealNode('route-node');

  const ruleCfg = buildSingBoxConfig(makeConnectReq(node, { routingMode: 'rule' }));
  assert.equal(ruleCfg.route.final, 'proxy');
  assert.equal(ruleCfg.dns.final, 'dns-remote');
  assert.ok(ruleCfg.dns.rules.length > 0, 'Rule mode splits CN DNS to dns-direct');

  const globalCfg = buildSingBoxConfig(makeConnectReq(node, { routingMode: 'global' }));
  assert.equal(globalCfg.route.final, 'proxy');
  assert.equal(globalCfg.dns.final, 'dns-remote');
  assert.equal(globalCfg.dns.rules.length, 0, 'Global mode routes all DNS through remote DoH');

  const directCfg = buildSingBoxConfig(makeConnectReq(node, { routingMode: 'direct' }));
  assert.equal(directCfg.route.final, 'direct');
  assert.equal(directCfg.dns.final, 'dns-direct');

  // Verify dynamic port propagation in TelemetrySnapshot and zero fake 1428 counter
  const binDir = makeTempDir('veil-bin-');
  const dataDir = makeTempDir('veil-data-');
  const guard = new WinProxyGuard(dataDir, makeMockRegistry().ops());
  const mgr = new SingBoxManager(binDir, dataDir, () => {}, {
    proxyGuard: guard,
    disableTelemetryLoop: true,
    pickPorts: async () => ({ mixedPort: 27890, socksPort: 27891, clashApiPort: 29190 }),
    validateConfigStdin: async () => ({ ok: true }),
    spawnProcess: () => makeFakeChild(),
    waitForPortListening: async () => true,
    verifyRemoteReachability: async () => ({ ok: true, exitIp: '203.0.113.88' })
  });

  assert.equal(mgr.getSnapshot().blockedCount, 0, 'Initial blockedCount must be 0, not fake 1428');
  assert.equal(mgr.getSnapshot().activeIp, '本地直连', 'Disconnected IP must not be fake 114.88.204.17');

  await mgr.connect(makeConnectReq(node));
  const snap = mgr.getSnapshot();
  assert.equal(snap.mixedPort, 27890);
  assert.equal(snap.socksPort, 27891);
  assert.equal(snap.netShieldRuleCount, NETSHIELD_BLOCKED_DOMAINS.length);

  await mgr.disconnect();
  fs.rmSync(binDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('5c. SecureVault persists routingMode, security toggles, autopilot rules, and custom .exe splitApps', () => {
  const dataDir = makeTempDir('veil-vault-policies-');
  const fakeCrypto = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(s, 'utf8'),
    decryptString: (b) => b.toString('utf8')
  };

  const vault1 = new SecureVault(dataDir, fakeCrypto);
  assert.equal(vault1.getState().routingMode, 'rule');
  assert.ok(vault1.getState().splitApps.length >= 5);

  const customApps = [
    { id: 'custom_dingtalk', name: '钉钉', proc: 'DingTalk.exe', executables: ['DingTalk.exe'], mode: 'bypass' },
    ...vault1.getState().splitApps
  ];
  const toggledSec = vault1.getState().security.map((s) => (s.id === 'netshield' ? { ...s, enabled: false } : s));

  vault1.update({
    routingMode: 'global',
    security: toggledSec,
    splitApps: customApps
  });

  // Reload from disk in a fresh SecureVault instance
  const vault2 = new SecureVault(dataDir, fakeCrypto);
  assert.equal(vault2.getState().routingMode, 'global');
  assert.equal(vault2.getState().security.find((s) => s.id === 'netshield').enabled, false);
  assert.equal(vault2.getState().splitApps[0].id, 'custom_dingtalk');
  assert.deepEqual(vault2.getState().splitApps[0].executables, ['DingTalk.exe']);

  fs.rmSync(dataDir, { recursive: true, force: true });
});

// ============================================================================
// 6. Dual-VPN Isolated Coexistence Mode & Protected App Vault / Process Guard
// ============================================================================

test('6a. Dual-VPN Isolated Mode ("isolated") never overwrites or disables another running VPN system proxy', async () => {
  const binDir = makeTempDir('veil-iso-bin-');
  const dataDir = makeTempDir('veil-iso-data-');
  // Simulate another VPN already running on the user's PC at 127.0.0.1:7890
  const reg = makeMockRegistry({
    ProxyEnable: '0x1',
    ProxyServer: '127.0.0.1:7890',
    ProxyOverride: 'localhost;<local>'
  });
  const guard = new WinProxyGuard(dataDir, reg.ops());
  let currentChild = null;
  const lostReasons = [];

  const mgr = new SingBoxManager(binDir, dataDir, () => {}, {
    proxyGuard: guard,
    disableTelemetryLoop: true,
    onTunnelLost: (r) => lostReasons.push(r),
    pickPorts: async () => ({ mixedPort: 17890, socksPort: 17891, clashApiPort: 19190 }),
    validateConfigStdin: async () => ({ ok: true }),
    spawnProcess: () => {
      currentChild = makeFakeChild();
      return currentChild;
    },
    waitForPortListening: async () => true,
    verifyRemoteReachability: async () => ({ ok: true, exitIp: '198.51.100.123', latencyMs: 28 })
  });

  await mgr.connect(makeConnectReq(makeRealNode('us-clean'), { takeoverMode: 'isolated' }));
  assert.equal(mgr.getSnapshot().status, 'connected');
  assert.equal(mgr.getSnapshot().mixedPort, 17890);
  assert.equal(reg.writes.length, 0, 'Isolated mode must make ZERO Windows registry writes');
  assert.equal(reg.store.ProxyEnable, '0x1');
  assert.equal(reg.store.ProxyServer, '127.0.0.1:7890', 'Other VPN system proxy remains untouched');

  // Disconnect VEIL -> other VPN proxy STILL untouched, and onTunnelLost fires
  await mgr.disconnect();
  assert.equal(reg.writes.length, 0);
  assert.equal(reg.store.ProxyEnable, '0x1');
  assert.equal(reg.store.ProxyServer, '127.0.0.1:7890');
  assert.deepEqual(lostReasons, ['disconnect']);

  // Reconnect and simulate unexpected kernel crash -> onTunnelLost('crash') fires, other VPN still untouched
  await mgr.connect(makeConnectReq(makeRealNode('us-clean'), { takeoverMode: 'isolated' }));
  currentChild.exitCode = 1;
  currentChild.emit('exit', 1, null);
  assert.equal(mgr.getSnapshot().status, 'disconnected');
  assert.equal(reg.writes.length, 0);
  assert.deepEqual(lostReasons, ['disconnect', 'crash']);

  fs.rmSync(binDir, { recursive: true, force: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('6b. AppVaultManager blocks launch when VPN off or on HK node, intercepts desktop unauthorized opens, and injects anti-leak flags', async () => {
  const { AppVaultManager } = require('../dist-electron/core/appVaultManager.js');
  const dataDir = makeTempDir('veil-appvault-');

  const usNode = { ...makeRealNode('us-1'), code: 'US', country: '美国', city: '洛杉矶' };
  const hkNode = { ...makeRealNode('hk-1'), code: 'HK', country: '中国香港', city: '香港 #01' };

  const apps = [
    {
      id: 'app-claude',
      name: 'Claude 桌面版',
      exePath: 'C:\\FakeApps\\Claude.exe',
      exeName: 'Claude.exe',
      kind: 'electron-client',
      pinnedNodeId: usNode.id,
      blockRestrictedRegions: true,
      guardWhenLocked: true,
      killOnDisconnect: true
    },
    {
      id: 'app-edge-sandbox',
      name: 'Claude Edge 沙盒',
      exePath: 'C:\\FakeApps\\msedge.exe',
      exeName: 'msedge.exe',
      kind: 'isolated-browser',
      targetUrl: 'https://claude.ai',
      pinnedNodeId: usNode.id,
      blockRestrictedRegions: true,
      guardWhenLocked: false,
      killOnDisconnect: true
    }
  ];

  let curSnap = {
    status: 'disconnected',
    handshakeStep: 0,
    engineMode: 'live',
    downMBps: 0,
    upMBps: 0,
    totalGB: 0,
    uptimeSeconds: 0,
    blockedCount: 0,
    netShieldRuleCount: 25,
    activeIp: '本地直连',
    activePing: 0,
    activeNodeId: '',
    mixedPort: 17890,
    socksPort: 17891,
    speedTesting: false,
    wifiSsid: null,
    wifiOpen: false,
    killSwitchTripped: false
  };

  let runningExes = new Set();
  const killedImages = [];
  const killedPids = [];
  const spawnedCalls = [];
  const alerts = [];
  let nextPid = 4100;

  const vaultMgr = new AppVaultManager({
    userDataDir: dataDir,
    getApps: () => apps,
    getNodes: () => [usNode, hkNode],
    getTakeoverMode: () => 'isolated',
    getTelemetry: () => curSnap,
    getPorts: () => ({ mixedPort: 17890, socksPort: 17891, clashApiPort: 19190 }),
    onRuntimeChanged: () => {},
    onInterceptAlert: (m) => alerts.push(m),
    deps: {
      disableGuardLoop: true,
      fileExists: () => true,
      listRunningExeNames: async () => runningExes,
      killByImageName: async (img) => {
        killedImages.push(img);
        runningExes.delete(img.toLowerCase());
      },
      killByPidTree: async (pid) => {
        killedPids.push(pid);
      },
      spawnApp: (exePath, args, env) => {
        const fake = new EventEmitter();
        fake.pid = ++nextPid;
        spawnedCalls.push({ exePath, args, env, pid: fake.pid });
        return fake;
      }
    }
  });

  // 1. Disconnected: launch is rejected AND unauthorized desktop open of Claude.exe is intercepted & killed
  const resDisconnected = await vaultMgr.launchAuthorizedApp('app-claude');
  assert.equal(resDisconnected.ok, false);
  assert.equal(resDisconnected.needsConnect, true);

  // User tries to double-click Claude.exe on Desktop while VPN is off (and msedge.exe is also open normally)
  runningExes = new Set(['claude.exe', 'msedge.exe']);
  await vaultMgr.checkProcessesOnce();
  assert.deepEqual(killedImages, ['Claude.exe'], 'Claude.exe must be killed, while normal msedge.exe is NEVER killed by image name');
  assert.equal(alerts.length, 1);

  // 2. Connected to Hong Kong (restricted region): launch is blocked!
  curSnap = { ...curSnap, status: 'connected', activeNodeId: hkNode.id, activeIp: '103.214.20.88' };
  const resHk = await vaultMgr.launchAuthorizedApp('app-claude');
  assert.equal(resHk.ok, false);
  assert.match(resHk.message, /受限地区/);

  // 3. Connected to US clean node: authorized launch succeeds with clean Crashpad-stripped env & localhost-safe flags!
  process.env.CHROME_CRASHPAD_PIPE_NAME = '\\\\.\\pipe\\crashpad_fake_parent';
  curSnap = { ...curSnap, status: 'connected', activeNodeId: usNode.id, activeIp: '198.51.100.10' };
  const resUs = await vaultMgr.launchAuthorizedApp('app-claude');
  delete process.env.CHROME_CRASHPAD_PIPE_NAME;

  assert.equal(resUs.ok, true);
  assert.equal(spawnedCalls.length, 1);
  assert.ok(spawnedCalls[0].args.includes('--proxy-server=http://127.0.0.1:17890'));
  assert.ok(spawnedCalls[0].args.includes('--proxy-bypass-list=localhost;127.0.0.1;<-loopback>'));
  assert.equal(
    spawnedCalls[0].args.some((a) => a.startsWith('--host-resolver-rules=')),
    false,
    'Desktop Electron/VSCode clients must not block internal localhost language servers'
  );
  assert.equal(spawnedCalls[0].env.CHROME_CRASHPAD_PIPE_NAME, undefined, 'Parent Electron Crashpad pipe MUST be stripped');
  assert.equal(spawnedCalls[0].env.HTTPS_PROXY, 'http://127.0.0.1:17890');
  assert.equal(spawnedCalls[0].env.ALL_PROXY, 'http://127.0.0.1:17890');

  // Launch isolated Edge browser sandbox -> uses dedicated --user-data-dir, --disable-quic & opens https://claude.ai
  const resBrowser = await vaultMgr.launchAuthorizedApp('app-edge-sandbox');
  assert.equal(resBrowser.ok, true);
  assert.ok(spawnedCalls[1].args.some((a) => a.startsWith('--user-data-dir=')));
  assert.ok(spawnedCalls[1].args.includes('--disable-quic'));
  assert.ok(spawnedCalls[1].args.includes('--force-webrtc-ip-handling-policy=disable_non_proxied_udp'));
  assert.ok(spawnedCalls[1].args.includes('https://claude.ai'));

  // ProcessGuard check while authorized & connected on US node -> does NOT kill Claude.exe
  killedImages.length = 0;
  runningExes = new Set(['claude.exe', 'msedge.exe']);
  await vaultMgr.checkProcessesOnce();
  assert.equal(killedImages.length, 0);

  // 4. VPN unexpectedly drops -> handleTunnelLost kills BOTH Claude (PID + image) AND isolated Edge sandbox PID (without killing normal Edge by image!)
  const killedCount = await vaultMgr.handleTunnelLost('crash');
  assert.equal(killedCount, 2);
  assert.deepEqual(killedPids, [4101, 4102]);
  assert.deepEqual(killedImages, ['Claude.exe']);

  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('6c. resolveDroppedAppFile resolves .exe directly and resolves Squirrel Update.exe .lnk desktop shortcuts to real app-* binary', async () => {
  const { resolveDroppedAppFile } = require('../dist-electron/core/appVaultManager.js');
  const tmpDir = makeTempDir('veil-drop-');

  // Create simulated Squirrel install layout: Update.exe + app-1.2.9\claude.exe + Desktop\Claude.lnk
  const squirrelRoot = path.join(tmpDir, 'AnthropicClaude');
  const appVerDir = path.join(squirrelRoot, 'app-1.2.9');
  fs.mkdirSync(appVerDir, { recursive: true });
  const updateExe = path.join(squirrelRoot, 'Update.exe');
  const realClaudeExe = path.join(appVerDir, 'claude.exe');
  fs.writeFileSync(updateExe, 'stub');
  fs.writeFileSync(realClaudeExe, 'real-binary');

  const lnkFile = path.join(tmpDir, 'Claude - 快捷方式.lnk');
  fs.writeFileSync(lnkFile, 'fake-lnk');

  const resolvedLnk = await resolveDroppedAppFile(lnkFile, () => ({
    target: updateExe,
    args: '--processStart "claude.exe"'
  }));
  assert.equal(resolvedLnk.ok, true);
  assert.equal(resolvedLnk.name, 'Claude');
  assert.equal(resolvedLnk.exeName, 'claude.exe');
  assert.equal(resolvedLnk.exePath, realClaudeExe);

  // Direct .exe drop
  const resolvedExe = await resolveDroppedAppFile(realClaudeExe);
  assert.equal(resolvedExe.ok, true);
  assert.equal(resolvedExe.exeName, 'claude.exe');

  // Unsupported file extension rejected cleanly
  const txtFile = path.join(tmpDir, 'notes.txt');
  fs.writeFileSync(txtFile, 'hello');
  const rejected = await resolveDroppedAppFile(txtFile);
  assert.equal(rejected.ok, false);

  // Self VEIL VPN binary rejected cleanly
  const selfExe = path.join(tmpDir, 'VEIL VPN.exe');
  fs.writeFileSync(selfExe, 'self');
  const selfRes = await resolveDroppedAppFile(selfExe);
  assert.equal(selfRes.ok, false);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('6d. Imported nodes default to ping=0 (unmeasured), pre-existing running apps are never ambushed, and alert cooldown stops popup storms', async () => {
  const { parseSubscriptionContent } = require('../dist-electron/core/subscriptionParser.js');
  const { AppVaultManager } = require('../dist-electron/core/appVaultManager.js');

  const nodes = parseSubscriptionContent(
    'vless://11111111-2222-3333-4444-555555555555@192.50.131.233:8443?security=reality&pbk=ABC&sid=1234&sni=www.apple.com#JP-Real'
  );
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].ping, 0, 'Newly imported nodes must start with ping=0 (unmeasured), never fake numbers');

  const dataDir = makeTempDir('veil-storm-');
  const apps = [];
  let runningExes = new Set(['antigravity.exe']);
  const killedImages = [];
  const alerts = [];

  const vaultMgr = new AppVaultManager({
    userDataDir: dataDir,
    getApps: () => apps,
    getNodes: () => nodes,
    getTakeoverMode: () => 'isolated',
    getTelemetry: () => ({
      status: 'disconnected',
      handshakeStep: 0,
      engineMode: 'live',
      downMBps: 0,
      upMBps: 0,
      totalGB: 0,
      uptimeSeconds: 0,
      blockedCount: 0,
      netShieldRuleCount: 25,
      activeIp: '本地直连',
      activePing: 0,
      activeJitter: 0,
      activeNodeId: '',
      mixedPort: 17890,
      socksPort: 17891,
      speedTesting: false,
      wifiSsid: null,
      wifiOpen: false,
      killSwitchTripped: false
    }),
    getPorts: () => ({ mixedPort: 17890, socksPort: 17891, clashApiPort: 19190 }),
    onRuntimeChanged: () => {},
    onInterceptAlert: (m) => alerts.push(m),
    deps: {
      disableGuardLoop: true,
      listRunningExeNames: async () => runningExes,
      killByImageName: async (img) => killedImages.push(img)
    }
  });

  // 1. User drags in Antigravity WHILE Antigravity.exe is already open -> must NOT kill it!
  apps.push({
    id: 'app-agy',
    name: 'Antigravity',
    exePath: 'C:\\Fake\\Antigravity.exe',
    exeName: 'Antigravity.exe',
    kind: 'electron-client',
    pinnedNodeId: null,
    blockRestrictedRegions: true,
    guardWhenLocked: true,
    killOnDisconnect: true
  });

  await vaultMgr.checkProcessesOnce();
  await vaultMgr.checkProcessesOnce();
  assert.equal(killedImages.length, 0, 'Pre-existing running app must NOT be ambushed on drag-in');
  assert.deepEqual(vaultMgr.getRuntimeState().unprotectedRunningAppIds, ['app-agy']);

  // 2. User closes Antigravity, then later tries to open it repeatedly with a respawning watchdog while VPN is off
  runningExes = new Set();
  await vaultMgr.checkProcessesOnce(); // clears pre-existing exemption

  for (let i = 0; i < 5; i++) {
    runningExes = new Set(['antigravity.exe']);
    await vaultMgr.checkProcessesOnce();
  }
  assert.equal(alerts.length, 1, '60s alert cooldown must guarantee at most 1 notification, never a popup storm');
  assert.equal(killedImages.length, 2, 'Respawn circuit breaker pauses killing after 2 rapid respawns');

  fs.rmSync(dataDir, { recursive: true, force: true });
});

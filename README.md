# VEIL VPN — Windows 11 Desktop Client (v1.4.0)

A Windows 11 desktop VPN & proxy client featuring an optical frosted-glass interface, interactive 3D orthographic dot-matrix globe with camera fly-to, tactile hardware acoustics, system tray floating widget, **Protected App Vault & Dual-VPN Isolation Mode**, and a pinned `sing-box 1.14.4` + `Wintun 0.14.1` core architecture.

## Key Capabilities in v1.4.0

- **Protected App Vault & Anti-Ban Process Guard (`应用保险箱`)**:
  - Lock desktop clients (such as `Claude.exe`, `Cursor.exe`), isolated browser sandboxes (Edge / Chrome with clean cookie profile, WebRTC non-proxied UDP disabled, and forced remote DNS), and encrypted PowerShell AI terminals inside VEIL VPN.
  - **No-VPN / No-Launch Guard**: Intercepts and terminates guarded standalone clients if opened from the desktop while VEIL is disconnected, connected to a restricted region (e.g. `HK`), or bypassed outside the App Vault.
  - **Millisecond Disconnect Emergency Stop**: Automatically closes protected clients and isolated browser/terminal sessions the instant the VPN tunnel disconnects or crashes, preventing plaintext fallback IP leaks.
- **Dual-VPN Zero-Conflict Coexistence (`仅应用仓隔离模式 / isolated`)**:
  - Runs VEIL on an isolated local encrypted port (auto-avoiding port 7890 conflicts) **without** modifying Windows System Proxy registry settings or global NIC routes — allowing another daily VPN to run simultaneously on the host PC with zero interference.

- **3-Mode Intelligent Routing (`Rule / Global / Direct`)**:
  - **智能分流 (`rule`)**: Splits mainland China domains & private LAN directly while routing international & AI developer domains through the active encrypted tunnel with split DoH DNS (`223.5.5.5` direct / `1.1.1.1` via proxy).
  - **全局代理 (`global`)**: Routes all internet traffic & DoH DNS through the active tunnel while preserving optional LAN access and explicit bypass processes.
  - **全局直连 (`direct`)**: Routes default traffic directly while allowing designated `proxy` split-tunnel executables to use the encrypted outbound.
- **Full Subscription & Clash YAML Compatibility**:
  - Supports Base64 subscriptions, Clash / Mihomo YAML (`VLESS Reality` with `reality-opts`, `flow`, `client-fingerprint`, `VMess` / `Trojan` over `ws` / `grpc` / `h2` / `httpupgrade`, `Hysteria2` with `salamander` obfs, `Shadowsocks` SIP002 & legacy Base64 + plugins, `WireGuard` `.conf` / URI / `reserved`, and `SOCKS5`).
- **Encrypted Policy Persistence, Custom `.exe` Split Tunneling & Live Hot-Reload**:
  - Persists subscriptions, nodes, routing mode, Security Shield toggles, Auto-Pilot rules, and custom `.exe` per-app split-tunnel rules in Windows DPAPI (`vault.enc`), synchronized in real time between the main console and tray popover.
- **Authentic Speed Test, Open Wi-Fi Auto-Pilot & Sleep Self-Healing**:
  - Bandwidth speed test streams real HTTPS traffic via the local proxy from `speed.cloudflare.com` (zero synthetic traffic inflation).
  - Automatically initiates encrypted protection on unencrypted open Wi-Fi hotspots, selects lowest-latency nodes, and verifies/reconnects tunnels automatically upon Windows sleep wake-up (`system-resume`).

## Security & Architecture Scope

- **Verified "Protected" State**:
  - Real nodes require a present `sing-box.exe` binary and valid outbound spec; missing cores always report an explicit error instead of silently falling back to demo mode.
  - VEIL only reports **Protected / 已保护** after the local proxy port is listening **and** an end-to-end remote reachability probe through the active proxy succeeds.
- **Credentials & Zero-Disk Runtime Config**:
  - Saved subscriptions and node credentials are encrypted at rest via Windows DPAPI (`safeStorage`, `VEIL1` format) with restricted file permissions. If OS encryption is unavailable, VEIL keeps credentials in memory only and warns the user rather than silently writing plaintext to disk.
  - Runtime `sing-box` configuration is validated (`check -c stdin`) and launched (`run -c stdin`) strictly over standard input — no plaintext runtime config file is written to disk.
  - Logs and error messages redact subscription URL tokens, UUIDs, passwords, and WireGuard private keys.
- **Honest Network Takeover & Kill Switch Boundaries**:
  - **System Proxy Mode (No Admin Required)**: Manages Windows HKCU `Internet Settings` with immediate rollback on partial write failure and WinINet live refresh. **Scope**: covers only applications that respect Windows system proxy settings; raw-socket, UDP, or proxy-bypassing applications are not covered. When Kill Switch is enabled and `sing-box` crashes, the dead local proxy address is retained to block proxy-aware apps until manually restored.
  - **TUN Virtual NIC Mode (`Wintun`, Admin Required)**: Uses `sing-box` `auto_route` and `strict_route` while the kernel process is running. **Scope limitation**: `strict_route` does **not** provide an OS-independent firewall kill-switch after `sing-box` crashes or is forcibly terminated; once the process ends, IPv4/IPv6/DNS routes fall back to the default adapter.
  - **Diagnostics Transparency**: Audit results explicitly distinguish **Live Probes (实测探针)** from **Config-Only Checks (仅配置检查)**.

## Signed Windows Releases & Supply-Chain Hardening

- `scripts/fetch-core.mjs` pins exact versions (`sing-box 1.14.4`, `Wintun 0.14.1`) and verifies pre-recorded **SHA-256** checksums on both downloaded archives and extracted binaries, aborting immediately on mismatch.
- `.github/workflows/release-win.yml` requires Windows Authenticode signing credentials via GitHub Secrets and **refuses to publish unsigned official releases**:
  - `WIN_CSC_LINK`: Base64-encoded `.pfx`/`.p12` code-signing certificate (or HTTPS URL).
  - `WIN_CSC_KEY_PASSWORD`: Certificate private key password.
  - `WIN_PUBLISHER_NAME`: Exact Subject CN of the signing certificate (embedded into `electron-builder` for `electron-updater` `verifyUpdateCodeSignature` publisher identity checks).

## Local Development & Verification

```powershell
# 1. Install dependencies
npm.cmd install

# 2. Fetch & SHA-256 verify pinned sing-box.exe & wintun.dll into resources/bin/
npm.cmd run fetch-core

# 3. Typecheck, build, verify sing-box 1.14 config schemas & run security regression tests
npm.cmd run typecheck
npm.cmd run build
npm.cmd run verify-core-config
npm.cmd test

# 4. Start desktop client
npm.cmd start
```

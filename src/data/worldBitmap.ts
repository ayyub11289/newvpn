import { AutoPilotRule, SecurityToggle, SplitAppRule } from '../types';

export const DEFAULT_AUTOPILOT: AutoPilotRule[] = [
  { id: 'wifi', title: '陌生公共 Wi-Fi 自动接管', desc: '检测到未加密开放热点时自动拉起加密隧道', enabled: true },
  { id: 'ai-route', title: 'AI 与研发域名智能选线', desc: '智能分流下访问 OpenAI / Anthropic / GitHub 强制走加密出口', enabled: true },
  { id: 'media-4k', title: '低延迟节点自动优选', desc: '一键连接未指定节点或唤醒恢复时优先选择实测最低延迟节点', enabled: false },
  { id: 'cn-direct', title: '国内域名与政务网银直连', desc: '智能分流下 .cn、国内银行、微信支付宝及主流国内站点自动直连', enabled: true }
];

export const DEFAULT_SECURITY: SecurityToggle[] = [
  { id: 'killswitch', title: '有限断线保护 (Kill Switch)', desc: '系统代理模式在内核崩溃后锁定失效代理（覆盖遵循系统代理的应用）；TUN strict_route 在进程运行期生效', enabled: true },
  { id: 'netshield', title: 'NetShield 广告与追踪拦截', desc: '通过 sing-box reject 规则阻断常见广告联盟、遥测与追踪域名', enabled: true },
  { id: 'pqkem', title: '会话指纹轮换显示', desc: '在连接中枢周期刷新会话指纹标识（实际加密算法由节点协议决定）', enabled: true },
  { id: 'lan', title: '局域网设备直连 (LAN)', desc: '允许直连访问本地私有网段 NAS、路由器、打印机与局域网调试端口', enabled: true }
];

export const DEFAULT_SPLIT_APPS: SplitAppRule[] = [
  { id: 'browser', name: 'Arc / Chrome 浏览器', proc: 'chrome.exe, msedge.exe', executables: ['chrome.exe', 'msedge.exe', 'arc.exe'], mode: 'proxy' },
  { id: 'terminal', name: 'Terminal / Git / Docker', proc: 'git.exe, ssh.exe, docker.exe', executables: ['git.exe', 'ssh.exe', 'docker.exe', 'node.exe'], mode: 'proxy' },
  { id: 'wechat', name: '微信 / 国内网银服务', proc: 'WeChat.exe · 低延迟直连', executables: ['WeChat.exe', 'Weixin.exe', 'QQ.exe'], mode: 'bypass' },
  { id: 'steam', name: 'Steam 游戏平台', proc: 'steam.exe · 下载走直连', executables: ['steam.exe', 'steamwebhelper.exe'], mode: 'bypass' },
  { id: 'spotify', name: 'Spotify / 流媒体客户端', proc: 'Spotify.exe · 跨区解锁', executables: ['Spotify.exe'], mode: 'proxy' }
];

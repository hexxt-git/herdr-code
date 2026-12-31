// Pure readings of the tailscale CLI's output; tests: node mods/tailscale/model.test.mjs

const short = (dnsName, fallback) => (dnsName ? dnsName.split(".")[0] : fallback ?? "");

export function readStatus(json) {
  const s = JSON.parse(json);
  const device = (p) => ({
    id: p.ID,
    name: short(p.DNSName, p.HostName),
    dns: (p.DNSName ?? "").replace(/\.$/, ""),
    ip: p.TailscaleIPs?.[0] ?? "",
    os: p.OS ?? "",
    online: Boolean(p.Online),
    lastSeen: p.LastSeen && !p.LastSeen.startsWith("0001") ? Date.parse(p.LastSeen) : null,
    exitOption: Boolean(p.ExitNodeOption),
    exit: Boolean(p.ExitNode),
    canReceive: p.TaildropTarget === 1,
  });
  return {
    state: s.BackendState,
    authURL: s.AuthURL || null,
    tailnet: s.CurrentTailnet?.Name ?? null,
    self: s.Self?.ID ? device(s.Self) : null,
    // Mullvad's exit servers arrive as hundreds of peers; they aren't the person's devices.
    peers: Object.values(s.Peer ?? {}).filter((p) => !/\.mullvad\.ts\.net\.?$/.test(p.DNSName ?? "")).map(device)
      .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name)),
    // "Tailscale is stopped." only repeats the switch.
    health: (s.Health ?? []).filter((h) => !/^Tailscale is stopped/.test(h)),
  };
}

export function readPrefs(json) {
  const p = JSON.parse(json);
  return {
    routes: Boolean(p.RouteAll),
    dns: Boolean(p.CorpDNS),
    shields: Boolean(p.ShieldsUp),
    ssh: Boolean(p.RunSSH),
    lan: Boolean(p.ExitNodeAllowLANAccess),
    exitNode: p.ExitNodeID || p.ExitNodeIP || null,
    advertiseExit: (p.AdvertiseRoutes ?? []).includes("0.0.0.0/0"),
  };
}

// One entry per served port: { port, kind: "https" | "http" | "tcp", target, url, funnel }.
export function readServe(json) {
  const s = JSON.parse(json || "{}") ?? {};
  return Object.entries(s.TCP ?? {}).map(([port, tcp]) => {
    const kind = tcp.HTTPS ? "https" : tcp.HTTP ? "http" : "tcp";
    const host = Object.keys(s.Web ?? {}).find((h) => h.endsWith(`:${port}`));
    const handlers = Object.values(s.Web?.[host]?.Handlers ?? {});
    const first = handlers[0];
    const target = tcp.TCPForward ?? first?.Proxy ?? first?.Path ?? (first?.Text !== undefined ? "text" : "");
    return {
      port, kind,
      target: target + (handlers.length > 1 ? ` +${handlers.length - 1}` : ""),
      url: kind === "tcp" || !host ? null : `${kind}://${host}`,
      funnel: Object.entries(s.AllowFunnel ?? {}).some(([h, on]) => on && h.endsWith(`:${port}`)),
    };
  });
}

// "pong from box (100.0.0.2) via 192.168.1.2:41641 in 45ms": relayed when it goes via DERP or a peer relay.
export function readPing(out) {
  const m = [...out.matchAll(/ via (\S+) in ([\d.]+m?s)/g)].pop();
  if (!m) return null;
  const relay = /^(?:DERP|peer-relay)\((.*)\)/.exec(m[1]);
  return { time: m[2], relay: relay ? relay[1] : null };
}

export function ago(ms) {
  const m = Math.max(0, ms) / 60_000;
  return m < 60 ? `${Math.max(1, Math.round(m))}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
}

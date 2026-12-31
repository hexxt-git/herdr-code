import assert from "node:assert/strict";
import { readStatus, readPrefs, readServe, readPing, ago } from "./model.js";

const peer = (over) => ({ ID: "p", DNSName: "box.tail1.ts.net.", HostName: "Box", TailscaleIPs: ["100.0.0.2"], OS: "linux", Online: true, LastSeen: "0001-01-01T00:00:00Z", TaildropTarget: 1, ...over });

const running = readStatus(JSON.stringify({
  BackendState: "Running", AuthURL: "", CurrentTailnet: { Name: "me" }, Health: ["Tailscale is stopped.", "DNS broken"],
  Self: peer({ ID: "me", DNSName: "mac.tail1.ts.net." }),
  Peer: { a: peer({ DNSName: "old.tail1.ts.net.", Online: false, LastSeen: "2026-11-22T07:01:19.1Z" }), b: peer({}), c: peer({ DNSName: "se-1.mullvad.ts.net." }) },
}));
assert.deepEqual(running.peers.map((p) => p.name), ["box", "old"]);
assert.equal(running.self.name, "mac");
assert.equal(running.peers[0].lastSeen, null);
assert.ok(running.peers[1].lastSeen > 0);
assert.deepEqual(running.health, ["DNS broken"]);

const fresh = readStatus(JSON.stringify({ BackendState: "NeedsLogin", AuthURL: "https://x", Self: { ID: "" }, Peer: null, CurrentTailnet: null }));
assert.equal(fresh.self, null);
assert.deepEqual(fresh.peers, []);
assert.equal(fresh.authURL, "https://x");

assert.equal(readPrefs('{"AdvertiseRoutes":["0.0.0.0/0","::/0"]}').advertiseExit, true);
assert.equal(readPrefs('{"AdvertiseRoutes":null,"RouteAll":true}').routes, true);

assert.deepEqual(readServe("{}"), []);
assert.deepEqual(readServe(JSON.stringify({
  TCP: { 7443: { HTTPS: true }, 22: { TCPForward: "127.0.0.1:22" } },
  Web: { "mac.ts.net:7443": { Handlers: { "/": { Proxy: "http://127.0.0.1:1" } } } },
  AllowFunnel: { "mac.ts.net:7443": true },
})), [
  { port: "22", kind: "tcp", target: "127.0.0.1:22", url: null, funnel: false },
  { port: "7443", kind: "https", target: "http://127.0.0.1:1", url: "https://mac.ts.net:7443", funnel: true },
]);

assert.deepEqual(readPing("pong from box (100.0.0.2) via 192.168.1.2:41641 in 45ms"), { time: "45ms", relay: null });
assert.deepEqual(readPing("pong from phone (100.0.0.3) via DERP(mad) in 188ms"), { time: "188ms", relay: "mad" });
assert.equal(readPing("no reply"), null);
assert.equal(ago(39 * 86_400_000), "39d");
console.log("ok");

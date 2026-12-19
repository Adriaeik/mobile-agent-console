// Discovers trusted console origins and grants read access only to dashboard data.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";

async function tailscaleStatus() {
  const { stdout } = await promisify(execFile)("tailscale", ["status", "--json"], {
    timeout: 1500, maxBuffer: 4 * 1024 * 1024
  });
  return JSON.parse(stdout);
}

export function tailnet(env) {
  if (!env.PUBLIC_ORIGIN || env.AUTH_MODE === "local") return "";
  const suffix = new URL(env.PUBLIC_ORIGIN).hostname.split(".").slice(1).join(".");
  return /^[a-z0-9-]+\.ts\.net$/.test(suffix) ? suffix : "";
}

export function candidates(status, env) {
  const suffix = tailnet(env);
  if (!suffix) return [];
  const hosts = new Map();
  function add(name, url, fixed) {
    const hostname = url.match(/^https:\/\/([a-z0-9-]+\.[a-z0-9-]+\.ts\.net):8443$/)?.[1];
    if (!hostname?.endsWith("." + suffix) || url === new URL(env.PUBLIC_ORIGIN).origin || !name) return;
    hosts.set(url, { name, url, fixed });
  }
  for (const peer of Object.values(status.Peer || {})) {
    if (!status.Self?.UserID || status.Self.Tags?.length || peer.Tags?.length || peer.UserID !== status.Self.UserID) continue;
    const host = peer.DNSName?.replace(/\.$/, "").toLowerCase();
    if (host) add(host.split(".")[0], "https://" + host + ":8443", false);
  }
  for (const entry of (env.PEER_CONSOLES || "").split(",")) {
    const [name, url, ...extra] = entry.trim().split("=");
    if (url && !extra.length) add(name.trim(), url.trim(), true);
  }
  return [...hosts.values()];
}

export function createDiscovery(env = process.env, status = tailscaleStatus, probe = fetch, clock = Date.now, timeout = 1200) {
  let cached = [], expires = 0, pending;
  async function refresh() {
    const info = await status().catch(() => null);
    const hosts = candidates(info || {}, env);
    if (!info) {
      // Keep stale entries visible without granting them CORS access.
      for (const peer of cached) {
        if (!hosts.some(host => host.url === peer.url)) hosts.push({ ...peer, stale: true });
      }
    }
    const results = await Promise.all(hosts.map(async ({ name, url, fixed, stale }) => {
      if (stale) return { name, url, online: false };
      let online = false;
      try {
        const response = await probe(url + "/api/config", {
          signal: AbortSignal.timeout(timeout), redirect: "error", credentials: "omit"
        });
        // Serve may deny the probing machine even when the browser user is authorized.
        online = response.headers.get("X-Agent-Console") === "1";
        await response.body?.cancel();
      } catch { /* Keep configured and previously discovered machines visible. */ }
      if (online || fixed || cached.some(peer => peer.url === url)) return { name, url, online };
    }));
    cached = results.filter(Boolean);
    expires = clock() + 60000;
    return cached;
  }
  return async () => {
    if (!tailnet(env) || clock() < expires) return cached;
    pending ??= refresh().finally(() => { pending = null; });
    return pending;
  };
}

export async function allowDashboard(req, res, discover) {
  res.vary("Origin");
  const origin = req.headers.origin;
  if (req.method !== "GET" || !origin) return;
  if ((await discover()).some(peer => peer.online && peer.url === origin)) {
    res.set("Access-Control-Allow-Origin", origin);
  }
}

function cpuSample() {
  const cpus = os.cpus();
  let idle = 0, ticks = 0;
  for (const { times } of cpus) {
    idle += times.idle;
    ticks += Object.values(times).reduce((sum, value) => sum + value, 0);
  }
  return { idle, ticks, count: cpus.length, time: Date.now() };
}

let previous = cpuSample();
let cpuPercent = null;

export function machineStats() {
  const sample = cpuSample();
  if (sample.time - previous.time >= 1000 && sample.ticks > previous.ticks) {
    cpuPercent = Math.round(100 * (1 - (sample.idle - previous.idle) / (sample.ticks - previous.ticks)));
    previous = sample;
  }
  const total = os.totalmem();
  return { cpus: sample.count, cpuPercent, total, used: total - os.freemem(), load: os.loadavg()[0] };
}

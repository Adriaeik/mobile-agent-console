// Exercises discovery, dashboard access and browser state without a live tailnet.
import test from "node:test";
import assert from "node:assert/strict";
import { createDiscovery, candidates, allowDashboard } from "../src/peers.js";
import { activeMachines, readMachine, loadMachines, saveMachines } from "../public/machines.js";
import { once } from "node:events";

const local = "https://one.example.ts.net:8443";
const remote = "https://two.example.ts.net:8443";
const env = { PUBLIC_ORIGIN: local, PEER_CONSOLES: "backup=https://three.example.ts.net:8443" };
const status = { Self: { UserID: 1 }, Peer: {
  a: { DNSName: "two.example.ts.net.", UserID: 1 },
  b: { DNSName: "one.example.ts.net.", UserID: 1 },
  c: { DNSName: "four.example.ts.net.", UserID: 2 },
  d: { DNSName: "two.example.ts.net.evil.org.", UserID: 1 }
} };

test("only same-owner peers and explicit bare tailnet origins, with static overrides", () => {
  assert.deepEqual(candidates(status, env).map(p => p.name), ["two", "backup"]);
  const invalid = ["http://two.example.ts.net:8443", remote+"/path", "https://x@two.example.ts.net:8443", "https://evil.org"];
  assert.deepEqual(candidates(status, { ...env, PEER_CONSOLES: ["lab="+remote, ...invalid.map(url=>"bad="+url)].join(",") })
    .map(p => p.name), ["lab"]);
});

test("coalesces discovery, expires cache and retains known hosts through timeouts", async () => {
  let calls = 0, now = 0;
  const discover = createDiscovery(env, async () => status, async (url, options) => {
    calls++;
    assert.equal(options.redirect, "error");
    assert.equal(options.headers, undefined);
    if (!now && url === remote+"/api/config") return new Response(null, {status:403, headers:{"X-Agent-Console":"1"}});
    return new Promise((_, reject) => options.signal.addEventListener("abort", reject));
  }, () => now, 10);
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    const [peers] = await Promise.all([discover(), discover()]);
    assert.deepEqual(peers.map(p => p.online), [true,false]);
    await discover();
    assert.equal(calls, 2);
    now = 61000;
    assert.deepEqual((await discover()).map(p => p.online), [false,false]);
  } finally { clearTimeout(keepAlive); }
});

test("dashboard CORS requires an exact online peer and GET", async () => {
  const discover = async () => [{url:remote,online:true}];
  for (const [method,origin,allowed] of [["GET",remote,true],["POST",remote,false],["GET",local+".evil",false]]) {
    const headers = new Headers();
    await allowDashboard({method,headers:{origin}}, {set:(k,v)=>headers.set(k,v),vary(){}}, discover);
    assert.equal(headers.get("Access-Control-Allow-Origin"), allowed ? remote : null);
    assert.equal(headers.has("Access-Control-Allow-Credentials"),false);
  }
});

test("peer route requires a verified identity and never allows cross-origin discovery", async t => {
  const previous = process.env;
  process.env = { ...previous, PORT: "0", HOST: "127.0.0.1", AUTH_MODE: "tailscale",
    PUBLIC_ORIGIN: "https://console.example.org", ALLOWED_TAILSCALE_USERS: "test@example.org" };
  t.after(() => { process.env = previous; });
  const { server } = await import("../src/server.js");
  t.after(() => server.close());
  if (!server.listening) await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port + "/api/peers";
  assert.equal((await fetch(url)).status, 401);
  const response = await fetch(url, { headers: { Origin: remote, "Tailscale-User-Login": "test@example.org" } });
  assert.equal(response.headers.has("Access-Control-Allow-Origin"), false);
  assert.deepEqual(await response.json(), { peers: [] });
});

test("daemon failure still permits configured consoles, but local development never probes", async () => {
  const unavailable = async () => { throw new Error("daemon unavailable"); };
  const discover = createDiscovery(env, unavailable, unavailable);
  assert.deepEqual(await discover(), [{name: "backup", url: "https://three.example.ts.net:8443", online: false}]);
  assert.deepEqual(await createDiscovery({...env, AUTH_MODE: "local"}, assert.fail, assert.fail)(), []);
});

test("browser reads hosts independently, omits credentials and isolates timeout", async () => {
  const results = await Promise.all([local,remote].map(url => readMachine(url, async (target, options) => {
    assert.equal(options.credentials,"omit");
    assert.equal(options.redirect,"error");
    if (target.startsWith(remote)) throw new DOMException("timeout","TimeoutError");
    return Response.json({sessions:[{id:"$1",name:"work"}]});
  })));
  assert.equal(results[0].sessions[0].name,"work");
  assert.equal(results[1].online,false);
});

test("machine filter round trips multiple origins, all and corrupt storage", () => {
  let value;
  const storage = {getItem:()=>value,setItem:(_,v)=>{value=v;}};
  saveMachines(storage,new Set([local,remote]));
  assert.deepEqual([...loadMachines(storage)],[local,remote]);
  assert.deepEqual([...activeMachines(loadMachines(storage), new Set([remote]))], [remote]);
  assert.equal(activeMachines(loadMachines(storage), new Set()).size, 0);
  saveMachines(storage,new Set());
  assert.equal(loadMachines(storage).size,0);
  value="{";
  assert.equal(loadMachines(storage).size,0);
});

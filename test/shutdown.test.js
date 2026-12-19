import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { closeRuntime } from "../src/shutdown.js";

test("shutdown closes sockets and their tmux PTYs before the HTTP server", () => {
  const calls = [];
  const socket = { close: (code) => calls.push(["socket", code]) };
  const terminal = { kill: () => calls.push(["terminal"]) };
  const resources = {
    heartbeatTimer: 42,
    sockets: { clients: new Set([socket]), close: () => calls.push(["websocket-server"]) },
    terminals: new Set([terminal]),
    server: { close: () => calls.push(["http-server"]) },
  };
  closeRuntime(resources, (timer) => calls.push(["timer", timer]));
  assert.deepEqual(calls, [
    ["timer", 42],
    ["socket", 1001],
    ["terminal"],
    ["websocket-server"],
    ["http-server"],
  ]);
});

test("the user service stops only the console process so named tmux sessions survive", async () => {
  const unit = await readFile(new URL("../systemd/mobile-agent-console.service", import.meta.url), "utf8");
  const service = unit.split("[Service]")[1].split(/^\[/m)[0];
  assert.deepEqual(service.match(/^KillMode=.*$/gm), ["KillMode=process"]);
});

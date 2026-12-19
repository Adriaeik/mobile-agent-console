// Fetches independent read-only snapshots and remembers the browser's machine filter.
import { readApiResponse } from "./api-client.js";

const key = "mobile-agent-console:machines";

export function loadMachines(storage) {
  try {
    const values = JSON.parse(storage.getItem(key));
    if (Array.isArray(values)) return new Set(values.filter(value => typeof value === "string"));
  } catch { /* Optional browser preference. */ }
  return new Set();
}

export function saveMachines(storage, selected) {
  try { storage.setItem(key, JSON.stringify([...selected])); } catch { /* Optional browser preference. */ }
}

export function activeMachines(selected, available) {
  // A saved selection may outlive a machine or a discovery outage.
  return new Set([...selected].filter(url => available.has(url)));
}

export async function readMachine(url, get = fetch) {
  try {
    const response = await get(url + "/api/sessions", {
      credentials: "omit", redirect: "error", signal: AbortSignal.timeout(3500)
    });
    const { sessions, stats } = await readApiResponse(response);
    if (!Array.isArray(sessions) || sessions.some(s => typeof s?.name !== "string" || !/^\$\d+$/.test(s.id))) {
      throw new Error("Invalid session list");
    }
    return { sessions, stats, online: true };
  } catch {
    return { sessions: [], online: false };
  }
}

// Loads extension scripts into a sandbox with a fake `chrome` and fast timers.
// No dependencies: Node's built-in test runner and vm only.
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");

const EXT = path.join(__dirname, "..", "extension");

function makeChrome({ storage = {}, pages = {}, focused = null } = {}) {
  const store = structuredClone(storage);
  const on = () => {
    const fns = new Set();
    return { fns, addListener: (f) => fns.add(f), removeListener: (f) => fns.delete(f) };
  };
  const ev = { alarm: on(), updated: on(), removed: on(), message: on(), storage: on() };
  const tabs = new Map();
  let nextTab = 100;
  const calls = []; // every page visit and in-page action, in order
  const fireLoaded = (id) => setImmediate(() => [...ev.updated.fns].forEach((f) => f(id, { status: "complete" })));

  const chrome = {
    storage: {
      local: {
        get: async (k) => (typeof k === "string" ? { [k]: structuredClone(store[k]) } : structuredClone(store)),
        set: async (o) => Object.assign(store, structuredClone(o)),
      },
      onChanged: ev.storage,
    },
    alarms: { create: () => {}, onAlarm: ev.alarm },
    runtime: { id: "test-extension", getPlatformInfo: async () => ({}), onMessage: ev.message, sendMessage: async () => ({}) },
    windows: { getLastFocused: async () => (typeof focused === "function" ? focused() : focused || { focused: false, tabs: [] }) },
    tabs: {
      create: async ({ url, active }) => {
        const id = nextTab++;
        tabs.set(id, { id, url, active });
        calls.push(["visit", url]);
        fireLoaded(id);
        return { id };
      },
      update: async (id, { url }) => {
        if (!tabs.has(id)) throw new Error("No tab with id " + id);
        tabs.get(id).url = url;
        calls.push(["visit", url]);
        fireLoaded(id);
        return { id };
      },
      get: async (id) => {
        if (!tabs.has(id)) throw new Error("No tab with id " + id);
        return tabs.get(id);
      },
      remove: async (id) => {
        tabs.delete(id);
        [...ev.removed.fns].forEach((f) => f(id));
      },
      onUpdated: ev.updated,
      onRemoved: ev.removed,
    },
    scripting: {
      executeScript: async ({ target, func, args }) => {
        calls.push([func.name, ...args]);
        const fake = pages[func.name];
        if (!fake) throw new Error("No fake page for " + func.name);
        return [{ result: await fake(...args, tabs.get(target.tabId)?.url) }];
      },
    },
  };
  return { chrome, store, ev, tabs, calls };
}

// Timers run on the next turn of the event loop, so an 8-22 second "read" takes no time.
function fastTimers() {
  return {
    setTimeout: (fn) => setImmediate(fn),
    clearTimeout: (t) => clearImmediate(t),
    setInterval: () => 0,
    clearInterval: () => {},
  };
}

function load(files, globals = {}) {
  const ctx = vm.createContext({ console, structuredClone, setImmediate, clearImmediate, ...fastTimers(), ...globals });
  ctx.self = ctx;
  ctx.window = ctx;
  ctx.importScripts = (...fs) => fs.forEach(run);
  function run(f) {
    vm.runInContext(fs.readFileSync(path.join(EXT, f), "utf8"), ctx, { filename: f });
  }
  files.forEach(run);
  return ctx;
}

// A fake provider: P(yes) comes from a marker in the tweet text. GREAT -> 0.95, GOOD -> 0.8, else 0.1.
function fakeFetch(log = []) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    log.push({ url, body, headers: init.headers });
    const answers = {};
    for (const [k, q] of Object.entries(body.questions)) {
      const t = q.instructions;
      answers[k] = { noul: t.includes("GREAT") ? 0.95 : t.includes("GOOD") ? 0.8 : 0.1 };
    }
    return { ok: true, status: 200, json: async () => ({ answers }) };
  };
}

module.exports = { EXT, makeChrome, load, fakeFetch };

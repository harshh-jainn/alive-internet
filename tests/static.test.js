// Cheap checks on the files themselves: everything the manifest and pages load exists,
// and no key handler cancels typing.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { EXT } = require("./harness");

const read = (f) => fs.readFileSync(path.join(EXT, f), "utf8");
const exists = (f) => fs.existsSync(path.join(EXT, f));

test("every file the manifest loads exists", () => {
  const m = JSON.parse(read("manifest.json"));
  const files = [m.background.service_worker, m.action.default_popup, ...m.content_scripts.flatMap((c) => [...(c.js || []), ...(c.css || [])])];
  for (const f of files) assert.ok(exists(f), `missing ${f}`);
});

test("every script background.js imports exists", () => {
  const m = read("background.js").match(/importScripts\(([^)]*)\)/);
  const files = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  assert.ok(files.includes("diverge.js"));
  for (const f of files) assert.ok(exists(f), `missing ${f}`);
});

test("every script the HTML pages load exists", () => {
  for (const page of fs.readdirSync(EXT).filter((f) => f.endsWith(".html"))) {
    for (const [, src] of read(page).matchAll(/<script src="([^"]+)"/g)) assert.ok(exists(src), `${page} loads missing ${src}`);
  }
});

test("Diverge has the permissions it uses", () => {
  const m = JSON.parse(read("manifest.json"));
  for (const p of ["storage", "alarms", "scripting"]) assert.ok(m.permissions.includes(p), `missing permission ${p}`);
  assert.ok(m.host_permissions.includes("https://x.com/*"), "needs x.com to run in the agent tab");
});

// Regression: `el.onkeydown = (e) => e.key === "Enter" && go()` returns false for every other key,
// and returning false from an on-handler cancels the keypress, so nothing could be typed.
test("no on-key handler is an expression arrow (returning false cancels typing)", () => {
  for (const f of fs.readdirSync(EXT).filter((f) => f.endsWith(".js"))) {
    const bad = read(f).match(/\.onkey\w+ *= *\(?[\w ,]*\)? *=> *(?![ {])/);
    assert.equal(bad, null, `${f}: ${bad?.[0]} — use a { block } body`);
  }
});

test("all scripts parse", () => {
  const vm = require("node:vm");
  for (const f of fs.readdirSync(EXT).filter((f) => f.endsWith(".js"))) {
    assert.doesNotThrow(() => new vm.Script(read(f), { filename: f }), f);
  }
});

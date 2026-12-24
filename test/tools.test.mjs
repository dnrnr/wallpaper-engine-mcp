// End-to-end tests: start the real MCP server against a fake Wallpaper Engine
// install and call tools the way a host does. No Wallpaper Engine required.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";

import { createFakeInstall } from "../test-support/fake-we.mjs";
import { McpClient } from "../test-support/mcp-client.mjs";

const install = createFakeInstall();
let client;

before(async () => {
  client = await McpClient.start({ env: install.env });
});

after(async () => {
  await client?.close();
  install.cleanup();
});

const createdProject = () => {
  const file = path.join(install.myDir, "probe", "project.json");
  return JSON.parse(fs.readFileSync(file, "utf8"));
};

test("the server exposes every documented tool", async () => {
  const names = (await client.listTools()).map((t) => t.name).sort();
  assert.deepEqual(names, [
    "we_apply_properties",
    "we_control",
    "we_create_web_wallpaper",
    "we_get_wallpaper",
    "we_list_wallpapers",
    "we_read_project_file",
    "we_set_wallpaper",
    "we_status",
    "we_write_project_file",
  ]);
});

test("listing tolerates hostile project.json field types", async () => {
  const { isError, json } = await client.call("we_list_wallpapers");
  assert.equal(isError, false);

  const byId = Object.fromEntries(json.wallpapers.map((w) => [w.id, w]));
  assert.equal(json.total, 4);

  // title: 42, type: 123, tags: "rock", contentrating: 5
  assert.equal(byId.broken.title, "broken", "non-string title falls back to the folder name");
  assert.equal(byId.broken.type, "unknown", "non-string type does not throw");
  assert.deepEqual(byId.broken.tags, [], "non-array tags become []");
  assert.equal(byId.broken.rating, undefined);

  // title "Workshop One", type "Scene", tags ["dark", 7, null]
  assert.equal(byId["111"].type, "scene");
  assert.deepEqual(byId["111"].tags, ["dark"], "non-string tags are dropped");

  // paths are not leaked in listings
  assert.equal(byId["mine-a"].path, undefined);
});

test("listing filters still work with dirty data", async () => {
  const byTag = await client.call("we_list_wallpapers", { query: "dark" });
  assert.deepEqual(byTag.json.wallpapers.map((w) => w.id), ["111"]);

  const byType = await client.call("we_list_wallpapers", { type: "web" });
  assert.deepEqual(byType.json.wallpapers.map((w) => w.id), ["mine-a"]);

  const mine = await client.call("we_list_wallpapers", { source: "mine" });
  assert.equal(mine.json.total, 2);
});

test("paths outside the wallpaper folders are refused", async () => {
  for (const wallpaper of [install.outsideDir, path.join(install.outsideDir, "outside-project")]) {
    const res = await client.call("we_get_wallpaper", { wallpaper });
    assert.equal(res.isError, true, `${wallpaper} must be refused`);
    assert.match(res.text, /outside your Wallpaper Engine/);
  }

  const outside = await client.call("we_read_project_file", {
    wallpaper: path.join(install.outsideDir, "outside-project"), filename: "project.json",
  });
  assert.equal(outside.isError, true);
  assert.doesNotMatch(outside.text, /Outside Project/);
});

test("relative traversal cannot escape a wallpaper folder", async () => {
  const viaRef = await client.call("we_get_wallpaper", { wallpaper: "../../../../outside/outside-project" });
  assert.equal(viaRef.isError, true);

  const viaFilename = await client.call("we_read_project_file", { wallpaper: "mine-a", filename: "../../broken/project.json" });
  assert.equal(viaFilename.isError, true);
  assert.match(viaFilename.text, /stay inside/);
});

test("symlinks cannot escape a wallpaper folder", { skip: !install.symlinkCreated }, async () => {
  const res = await client.call("we_read_project_file", { wallpaper: "mine-a", filename: "link-out/outside-project/project.json" });
  assert.equal(res.isError, true);
  assert.match(res.text, /stay inside/);
});

test("legitimate paths and titles still resolve", async () => {
  const byPath = await client.call("we_get_wallpaper", { wallpaper: path.join(install.myDir, "mine-a") });
  assert.equal(byPath.isError, false);
  assert.equal(byPath.json.project.title, "Mine A");

  const byJsonPath = await client.call("we_get_wallpaper", { wallpaper: path.join(install.myDir, "mine-a", "project.json") });
  assert.equal(byJsonPath.isError, false);

  const read = await client.call("we_read_project_file", { wallpaper: "mine-a", filename: "index.html" });
  assert.equal(read.isError, false);
  assert.match(read.text, /<p>Mine A<\/p>/);
});

test("file names that merely start with dots are allowed", async () => {
  const res = await client.call("we_read_project_file", { wallpaper: "mine-a", filename: "..foo" });
  assert.equal(res.isError, false, "a real file called '..foo' is not a traversal");
  assert.match(res.text, /leading dots/);
});

test("oversized files are rejected before they are read", async () => {
  const res = await client.call("we_read_project_file", { wallpaper: "mine-a", filename: "big.txt" });
  assert.equal(res.isError, true);
  assert.match(res.text, /400 KB/);
});

test("binary files are rejected instead of returning mojibake", async () => {
  const res = await client.call("we_read_project_file", { wallpaper: "mine-a", filename: "pic.mp4" });
  assert.equal(res.isError, true);
  assert.match(res.text, /binary/);
});

test("we_apply_properties leaves text alone and converts explicit hex", { skip: !install.canRunExe }, async () => {
  const res = await client.call("we_apply_properties", {
    properties: { title_text: "decade", label: "facade", schemecolor: "#ff8800", rate: 10 },
  });
  assert.equal(res.isError, false, res.text);
  assert.equal(res.json.applied.title_text, "decade", "a hex-looking word is still text");
  assert.equal(res.json.applied.label, "facade");
  assert.equal(res.json.applied.schemecolor, "1 0.5333 0");
  assert.equal(res.json.applied.rate, 10);
  assert.equal(res.json.verified, false);
  assert.equal(res.json.commandSent, true);
  const command = install.controlArgs().find((line) => line.includes("applyProperties"));
  assert.ok(command?.includes("RAW~("));
});

test("we_apply_properties sends raw quotes on Windows", { skip: process.platform !== "win32" }, async () => {
  // Wallpaper Engine reads RAW~(...)~END from the unparsed command line and exits 4 when the quotes are escaped as \\",
  // so record the exact command line with a tiny compiled exe instead of parsed arguments.
  const exe = path.join(install.root, "record command line.exe");
  const log = path.join(install.root, "command-line.txt");
  const source =
    "public static class P { public static void Main() { System.IO.File.WriteAllText(" +
    "System.Environment.GetEnvironmentVariable(\"WE_TEST_LOG\"), System.Environment.CommandLine); } }";
  execFileSync("powershell.exe", ["-NoProfile", "-Command", "Add-Type -TypeDefinition $env:SRC -OutputAssembly $env:OUT -OutputType ConsoleApplication"], {
    env: { ...process.env, SRC: source, OUT: exe },
  });
  const recorder = await McpClient.start({ env: { ...install.env, WE_EXE: exe, WE_TEST_LOG: log } });
  try {
    const res = await recorder.call("we_apply_properties", { properties: { accent: "#ff8800", label: 'a "b" c' }, monitor: 0 });
    assert.equal(res.isError, false, res.text);
    const line = fs.readFileSync(log, "utf8");
    const expected = `-control applyProperties -properties RAW~(${JSON.stringify({ accent: "1 0.5333 0", label: 'a "b" c' })})~END -monitor 0`;
    assert.ok(line.endsWith(expected), line);
  } finally {
    await recorder.close();
  }
});

test("we_apply_properties refuses values that would break the command line", async () => {
  const injected = await client.call("we_apply_properties", { properties: { schemecolor: "x~END" } });
  assert.equal(injected.isError, true);
  assert.match(injected.text, /~END/);

  const badKey = await client.call("we_apply_properties", { properties: { "a)~END": "1" } });
  assert.equal(badKey.isError, true);
});

test("engine failures are reported instead of silently succeeding", { skip: !install.canRunExe }, async () => {
  const failed = await client.call("we_control", { action: "close" });
  assert.equal(failed.isError, true);
  assert.match(failed.text, /closeWallpaper.*failed/s);

  const ok = await client.call("we_control", { action: "play" });
  assert.equal(ok.isError, false);
});

test("we_create_web_wallpaper validates properties before writing", async () => {
  const cases = [
    ["bool that is not a bool", [{ key: "flag", label: "F", type: "bool", value: "maybe" }], /bool value/],
    ["slider that is not a number", [{ key: "rate", label: "R", type: "slider", value: "abc" }], /slider value/],
    ["slider with min >= max", [{ key: "rate", label: "R", type: "slider", value: 5, min: 10, max: 5 }], /min \(10\) must be less than max/],
    ["slider value out of range", [{ key: "rate", label: "R", type: "slider", value: 50, min: 0, max: 10 }], /outside min\.\.max/],
    ["combo without options", [{ key: "mode", label: "M", type: "combo", value: "a" }], /non-empty options/],
    ["combo value not in options", [{ key: "mode", label: "M", type: "combo", value: "c", options: [{ label: "A", value: "a" }] }], /not one of its options/],
    ["duplicate keys", [{ key: "rate", label: "R", type: "slider", value: 1 }, { key: "rate", label: "R2", type: "slider", value: 2 }], /Duplicate property key/],
    ["reserved schemecolor key", [{ key: "schemecolor", label: "C", type: "color", value: "#fff" }], /Duplicate property key/],
    ["colour that is not a colour", [{ key: "accent", label: "A", type: "color", value: "banana" }], /color value/],
  ];

  for (const [label, properties, expected] of cases) {
    const res = await client.call("we_create_web_wallpaper", { title: "Invalid", html: "<p>x</p>", properties });
    assert.equal(res.isError, true, `${label} must be rejected`);
    assert.match(res.text, expected, label);
  }

  assert.equal(fs.existsSync(path.join(install.myDir, "invalid")), false, "nothing is written when validation fails");
});

test("we_create_web_wallpaper writes a project.json Wallpaper Engine will accept", async () => {
  const res = await client.call("we_create_web_wallpaper", {
    title: "Probe",
    html: "<p>hi</p>",
    css: "body { color: red; }",
    js: "console.log('hi');",
    properties: [
      { key: "flag", label: "F", type: "bool", value: "false" },
      { key: "rate", label: "R", type: "slider", value: 5, min: 0, max: 10, step: 0.5 },
      { key: "mode", label: "M", type: "combo", value: "b", options: [{ label: "A", value: "a" }, { label: "B", value: "b" }] },
      { key: "accent", label: "A", type: "color", value: "#ff8800" },
      { key: "note", label: "N", type: "text", value: "hello" },
    ],
  });
  assert.equal(res.isError, false, res.text);
  assert.equal(res.json.applied, false);

  const project = createdProject();
  assert.equal(project.type, "web");
  assert.equal(project.file, "index.html");

  const props = project.general.properties;
  assert.equal(props.flag.value, false, 'bool "false" must not become true');
  assert.equal(props.rate.value, 5);
  assert.equal(props.rate.fraction, true);
  assert.equal(props.rate.precision, 2);
  assert.equal(props.mode.value, "b");
  assert.deepEqual(props.mode.options.map((o) => o.value), ["a", "b"]);
  assert.equal(props.accent.value, "1 0.5333 0");
  assert.equal(props.note.type, "textinput");
  assert.equal(props.schemecolor.value, "0.98 0.62 0.15");

  assert.equal(fs.readFileSync(path.join(install.myDir, "probe", "style.css"), "utf8"), "body { color: red; }");
  const html = fs.readFileSync(path.join(install.myDir, "probe", "index.html"), "utf8");
  assert.match(html, /we-bridge\.js/);
  assert.match(html, /style\.css/);
  assert.match(html, /script\.js/);
});

test("we_write_project_file stays inside myprojects", async () => {
  const escaped = await client.call("we_write_project_file", { project: "../broken", filename: "x.js", content: "1" });
  assert.equal(escaped.isError, true);

  const outside = await client.call("we_write_project_file", { project: "probe", filename: "../../../../../../tmp/we-escape.js", content: "1" });
  assert.equal(outside.isError, true);
  assert.match(outside.text, /stay inside|myprojects/);

  const binary = await client.call("we_write_project_file", { project: "probe", filename: "evil.exe", content: "1" });
  assert.equal(binary.isError, true);

  const good = await client.call("we_write_project_file", { project: "probe", filename: "nested/deep.css", content: "body{}" });
  assert.equal(good.isError, false);
  assert.equal(fs.readFileSync(path.join(install.myDir, "probe", "nested", "deep.css"), "utf8"), "body{}");
});

test("we_status reports the install and per-source counts", async () => {
  const res = await client.call("we_status");
  assert.equal(res.isError, false, res.text);
  assert.equal(res.json.folder, install.weDir);
  assert.ok(res.json.counts.mine >= 2);
  assert.equal(res.json.counts.workshop, 1);
  assert.equal(res.json.counts.default, 1);
});

test("status labels unknown and saved paths", async () => {
  const config = path.join(install.weDir, "config.json");
  assert.equal((await client.call("we_status")).json.source, "unknown");
  fs.writeFileSync(config, JSON.stringify({ selectedwallpapers: { screen: { file: "saved.mp4" } } }));
  try {
    const { json } = await client.call("we_status");
    assert.equal(json.source, "config");
    assert.equal(json.current[0].path, "saved.mp4");
  } finally {
    fs.unlinkSync(config);
  }
});

test("monitor gaps preserve live paths and opening checks the target", { skip: !install.canRunExe }, async () => {
  const live = path.join(install.weDir, "live");
  fs.writeFileSync(live, path.join(install.myDir, "mine-a", "project.json"));
  try {
    const { json } = await client.call("we_status");
    assert.equal(json.source, "live");
    assert.equal(json.probes[0].result, "empty");
    assert.equal(json.current[0].monitor, 2);
    const set = (monitor) => client.call("we_set_wallpaper", { wallpaper: "Mine A", monitor });
    assert.match((await set(2)).text, /Live path matches/);
    assert.match((await set(0)).text, /Unverified/);
  } finally {
    fs.unlinkSync(live);
  }
});

test("activation failure preserves the project and its path", { skip: !install.canRunExe }, async () => {
  const { json } = await client.call("we_create_web_wallpaper", {
    title: "Draft", html: "<p>Draft</p>", apply: true, monitor: 9,
  });
  assert.equal(json.applied, false);
  assert.match(json.activationError, /no such monitor/);
  assert.ok(fs.existsSync(path.join(json.created, "project.json")));
});

test("one bounded previous version can be read and restored", async () => {
  const write = (content) => client.call("we_write_project_file", {
    project: "mine-a", filename: "theme.css", content,
  });
  const read = (filename) => client.call("we_read_project_file", { wallpaper: "mine-a", filename });
  assert.equal((await write("first")).isError, false);
  assert.match((await write("second")).text, /theme\.css\.we-backup/);
  assert.equal((await write("é".repeat(200001))).isError, true);
  assert.equal((await read("theme.css")).text, "second");
  const previous = await read("theme.css.we-backup");
  assert.equal(previous.text, "first");
  assert.equal((await write(previous.text)).isError, false);
  assert.equal((await read("theme.css")).text, "first");
  assert.equal((await read("theme.css.we-backup")).text, "second");
});

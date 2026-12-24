#!/usr/bin/env node
// Wallpaper Engine MCP: lets MCP clients browse, switch, tweak and create Wallpaper Engine wallpapers.
// Talks to Wallpaper Engine through its official command line (wallpaper64.exe -control ...).
// Writes only ever go into <wallpaper_engine>/projects/myprojects/.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const WORKSHOP_APP_ID = "431960";

// ---------- locating Wallpaper Engine ----------

function steamLibraries() {
  const roots = [
    "C:\\Program Files (x86)\\Steam",
    "C:\\Program Files\\Steam",
    process.env.STEAM_DIR,
  ].filter(Boolean);
  const libs = new Set();
  for (const root of roots) {
    libs.add(root);
    const vdf = path.join(root, "steamapps", "libraryfolders.vdf");
    try {
      const text = fs.readFileSync(vdf, "utf8");
      for (const m of text.matchAll(/"path"\s+"([^"]+)"/g)) libs.add(m[1].replace(/\\\\/g, "\\"));
    } catch {}
  }
  return [...libs];
}

function findWallpaperEngineDir() {
  const fromConfig = process.env.WE_DIR && process.env.WE_DIR.trim();
  if (fromConfig && fs.existsSync(fromConfig)) return fromConfig;
  for (const lib of steamLibraries()) {
    const dir = path.join(lib, "steamapps", "common", "wallpaper_engine");
    if (fs.existsSync(dir)) return dir;
  }
  return null;
}

function env() {
  const weDir = findWallpaperEngineDir();
  if (!weDir) {
    throw new Error(
      "Couldn't find Wallpaper Engine. Set the WE_DIR environment variable in your MCP client's server config, " +
        "or the 'Wallpaper Engine folder' option in the Claude Desktop extension settings, to the folder that contains " +
        "wallpaper64.exe (usually ...\\steamapps\\common\\wallpaper_engine)."
    );
  }
  const exe =
    process.env.WE_EXE ||
    ["wallpaper64.exe", "wallpaper32.exe"].map((f) => path.join(weDir, f)).find((f) => fs.existsSync(f));
  const libRoot = path.resolve(weDir, "..", "..", ".."); // <lib>/steamapps/common/wallpaper_engine -> <lib>
  return {
    weDir,
    exe,
    workshopDir: process.env.WE_WORKSHOP_DIR || path.join(libRoot, "steamapps", "workshop", "content", WORKSHOP_APP_ID),
    myDir: path.join(weDir, "projects", "myprojects"),
    defaultDir: path.join(weDir, "projects", "defaultprojects"),
  };
}

function runControl(command, args = [], { timeout = 15000, verbatim = false } = {}) {
  const { exe } = env();
  if (!exe) throw new Error("Found the Wallpaper Engine folder but not wallpaper64.exe / wallpaper32.exe in it.");
  return new Promise((resolve, reject) => {
    execFile(exe, ["-control", command, ...args], { timeout, windowsHide: true, windowsVerbatimArguments: verbatim }, (err, stdout, stderr) => {
      if (err) {
        const out = String(stdout || "").trim();
        const detail = [String(stderr || "").trim(), err.killed ? `timed out after ${timeout}ms` : "", err.message].filter(Boolean).join(" | ");
        const what = out ? `${detail} — Wallpaper Engine said: ${out}` : detail;
        return reject(new Error(`Wallpaper Engine command "${command}" failed: ${what}. Is Wallpaper Engine running?`));
      }
      resolve(String(stdout || "").trim());
    });
  });
}

function monitorArgs(monitor) {
  return monitor === undefined || monitor === null ? [] : ["-monitor", String(monitor)];
}

// ---------- reading wallpapers ----------

function readProject(dir) {
  const file = path.join(dir, "project.json");
  try {
    // project.json can be huge in broken/hostile projects; don't load those into memory.
    if (fs.statSync(file).size > 4_000_000) return null;
    return JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

function scan(dir, source) {
  const out = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const full = path.join(dir, e.name);
    try {
      const pj = readProject(full);
      if (!pj || typeof pj !== "object" || Array.isArray(pj)) continue;
      const general = pj.general && typeof pj.general === "object" ? pj.general : null;
      const properties = general && general.properties && typeof general.properties === "object" ? general.properties : null;
      out.push({
        id: e.name,
        source,
        // project.json is third-party data: never trust field types.
        title: typeof pj.title === "string" && pj.title.trim() ? pj.title : e.name,
        type: typeof pj.type === "string" && pj.type.trim() ? pj.type.toLowerCase() : "unknown",
        tags: Array.isArray(pj.tags) ? pj.tags.filter((t) => typeof t === "string") : [],
        rating: typeof pj.contentrating === "string" ? pj.contentrating : undefined,
        hasProperties: !!(properties && Object.keys(properties).length),
        path: full,
      });
    } catch {
      continue; // skip one unreadable project instead of failing the whole listing
    }
  }
  return out;
}

// config.json holds { "<user>": { "general": { "wallpaperconfig": { "selectedwallpapers": { "<monitor id>": { "file": ... } } } } } }
function selectedFromConfig(weDir) {
  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(path.join(weDir, "config.json"), "utf8").replace(/^﻿/, ""));
  } catch {
    return [];
  }
  // config.json also keeps saved profiles / history with their own "selectedwallpapers",
  // so collect every hit with its key path and prefer the live one: <user>.general.wallpaperconfig.
  const hits = [];
  const walk = (node, keys) => {
    if (!node || typeof node !== "object" || keys.length > 8) return;
    for (const [k, v] of Object.entries(node)) {
      if (k.toLowerCase() === "selectedwallpapers" && v && typeof v === "object" && !Array.isArray(v)) hits.push({ keys, v });
      else walk(v, [...keys, k.toLowerCase()]);
    }
  };
  walk(cfg, []);
  if (!hits.length) return [];
  const live = (h) => h.keys.length === 3 && h.keys[1] === "general" && h.keys[2] === "wallpaperconfig";
  const best = hits.find(live) || hits.slice().sort((a, b) => a.keys.length - b.keys.length)[0];
  const out = [];
  for (const [mon, sel] of Object.entries(best.v)) {
    if (sel && typeof sel === "object" && typeof sel.file === "string" && sel.file) out.push({ monitor: mon, path: sel.file, title: titleFor(sel.file) });
  }
  return out;
}

function titleFor(file) {
  const pj = readProject(path.dirname(file));
  return pj && pj.title ? pj.title : undefined;
}

function allWallpapers() {
  const e = env();
  return [...scan(e.myDir, "mine"), ...scan(e.workshopDir, "workshop"), ...scan(e.defaultDir, "default")];
}

// Resolve the deepest existing ancestor, so a symlinked parent can't be used to escape a folder.
function realpathDeep(p) {
  let cur = path.resolve(p);
  const rest = [];
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) return path.resolve(p);
    rest.unshift(path.basename(cur));
    cur = parent;
  }
  try {
    return path.join(fs.realpathSync(cur), ...rest);
  } catch {
    return path.resolve(p);
  }
}

function insideDir(p, dir) {
  const rel = path.relative(realpathDeep(dir), realpathDeep(p));
  return !!rel && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function wallpaperRoots(e) {
  return [e.myDir, e.workshopDir, e.defaultDir];
}

// Accepts a workshop id, a project folder name, a title, or an absolute path (project folder, project.json, or media file).
// Anything resolving outside the three wallpaper folders is refused, so these tools can't read arbitrary disk paths.
function resolveWallpaper(ref) {
  const e = env();
  const roots = wallpaperRoots(e);
  if (path.isAbsolute(ref)) {
    if (!fs.existsSync(ref)) throw new Error(`No such file or folder: ${ref}`);
    const stat = fs.statSync(ref);
    const dir = stat.isDirectory() ? ref : path.dirname(ref);
    if (!roots.some((r) => insideDir(dir, r))) {
      throw new Error(
        `"${ref}" is outside your Wallpaper Engine wallpaper folders (myprojects, workshop content, defaultprojects). ` +
          "Pass a workshop id, a project folder name, a title, or a path inside those folders."
      );
    }
    return { dir, file: stat.isDirectory() ? path.join(dir, "project.json") : ref };
  }
  const candidates = [
    [e.workshopDir, path.join(e.workshopDir, ref)],
    [e.myDir, path.join(e.myDir, ref)],
    [e.defaultDir, path.join(e.defaultDir, ref)],
  ];
  for (const [root, dir] of candidates) {
    if (!insideDir(dir, root)) continue; // rejects ../ traversal out of the install folders
    if (fs.existsSync(path.join(dir, "project.json"))) return { dir, file: path.join(dir, "project.json") };
  }
  const q = String(ref).toLowerCase();
  const all = allWallpapers();
  const hit = all.find((w) => w.title.toLowerCase() === q) || all.find((w) => w.title.toLowerCase().includes(q));
  if (hit) return { dir: hit.path, file: path.join(hit.path, "project.json") };
  throw new Error(`No wallpaper matches "${ref}". Use we_list_wallpapers to find its id.`);
}

// ---------- creating web wallpapers ----------

function slugify(s) {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "wallpaper"
  );
}

const PropSpec = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]*$/, "lowercase letters, digits, underscores"),
  label: z.string(),
  type: z.enum(["color", "slider", "bool", "combo", "text"]),
  value: z.union([z.string(), z.number(), z.boolean()]),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().positive().optional(),
  options: z.array(z.object({ label: z.string(), value: z.string() })).optional(),
})
  // Wallpaper Engine rejects the whole project.json when a property is malformed,
  // so every value is checked against its type here instead of silently writing junk.
  .superRefine((p, ctx) => {
    const bad = (message) => ctx.addIssue({ code: "custom", message: `Property "${p.key}": ${message}` });
    if (p.type === "color") {
      const s = String(p.value).trim();
      if (!/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(s) && !/^[0-9.]+ [0-9.]+ [0-9.]+$/.test(s))
        bad("color value must be hex (#rrggbb / #rgb) or 'r g b' floats between 0 and 1");
    } else if (p.type === "slider") {
      const n = Number(p.value);
      if (typeof p.value === "boolean" || !Number.isFinite(n)) {
        bad(`slider value must be a number, got ${JSON.stringify(p.value)}`);
        return;
      }
      const min = p.min ?? 0;
      const max = p.max ?? 100;
      if (min >= max) bad(`min (${min}) must be less than max (${max})`);
      else if (n < min || n > max) bad(`value ${n} is outside min..max (${min}..${max})`);
    } else if (p.type === "bool") {
      const okBool = typeof p.value === "boolean" || p.value === 0 || p.value === 1 || /^(true|false|yes|no|on|off|0|1)$/i.test(String(p.value).trim());
      if (!okBool) bad(`bool value must be true/false (or 1/0), got ${JSON.stringify(p.value)}`);
    } else if (p.type === "combo") {
      if (!p.options || !p.options.length) bad("combo needs a non-empty options array");
      else if (!p.options.some((o) => o.value === String(p.value))) bad(`value ${JSON.stringify(String(p.value))} is not one of its options`);
    }
  });

// Only values that explicitly start with '#' are colors; otherwise a title like "decade" would be "converted".
function hexToWeColor(v) {
  const s = String(v).trim();
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
  if (!m) return s; // assume already "r g b" floats, or plain text
  const h = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1];
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => +(c / 255).toFixed(4)).join(" ");
}

function toBool(v) {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  return ["true", "1", "yes", "on"].includes(String(v).trim().toLowerCase());
}

function toWeProperties(props = []) {
  const out = {};
  props.forEach((p, i) => {
    const base = { order: 100 + i, text: p.label };
    if (p.type === "color") out[p.key] = { ...base, type: "color", value: hexToWeColor(p.value) };
    else if (p.type === "slider")
      out[p.key] = {
        ...base,
        type: "slider",
        min: p.min ?? 0,
        max: p.max ?? 100,
        step: p.step ?? 1,
        fraction: !Number.isInteger(p.step ?? 1),
        precision: Number.isInteger(p.step ?? 1) ? 0 : 2,
        value: Number(p.value),
      };
    else if (p.type === "bool") out[p.key] = { ...base, type: "bool", value: toBool(p.value) };
    else if (p.type === "combo") out[p.key] = { ...base, type: "combo", options: p.options || [], value: String(p.value) };
    else out[p.key] = { ...base, type: "textinput", value: String(p.value) };
  });
  return out;
}

// Bridge: every user property becomes a CSS variable --we-<key> on :root and a "we-props" event,
// so the wallpaper's own CSS/JS can just use var(--we-accent) etc.
const BRIDGE_JS = `// Generated by the Wallpaper Engine MCP. Maps Wallpaper Engine user properties to CSS vars + an event.
(function () {
  var state = {};
  function toCss(v) {
    if (typeof v === "string" && /^[0-9.]+ [0-9.]+ [0-9.]+$/.test(v)) {
      var c = v.split(" ").map(function (x) { return Math.round(parseFloat(x) * 255); });
      return "rgb(" + c.join(",") + ")";
    }
    if (typeof v === "boolean") return v ? "1" : "0";
    return String(v);
  }
  window.wallpaperPropertyListener = {
    applyUserProperties: function (props) {
      for (var k in props) {
        if (!props[k] || !("value" in props[k])) continue;
        state[k] = props[k].value;
        document.documentElement.style.setProperty("--we-" + k, toCss(props[k].value));
      }
      window.dispatchEvent(new CustomEvent("we-props", { detail: Object.assign({}, state) }));
    }
  };
  window.weProps = state;
})();
`;

function injectTags(html, { css, js }) {
  let doc = html.trim();
  if (!/<html[\s>]/i.test(doc)) {
    doc = `<!DOCTYPE html>\n<html>\n<head>\n<meta charset="utf-8">\n</head>\n<body>\n${doc}\n</body>\n</html>`;
  }
  const head = `<script src="we-bridge.js"></script>\n${css ? '<link rel="stylesheet" href="style.css">\n' : ""}`;
  doc = /<\/head>/i.test(doc) ? doc.replace(/<\/head>/i, head + "</head>") : doc.replace(/<body[^>]*>/i, (m) => head + m);
  if (js) doc = /<\/body>/i.test(doc) ? doc.replace(/<\/body>/i, '<script src="script.js"></script>\n</body>') : doc + '\n<script src="script.js"></script>';
  return doc;
}

// ---------- server ----------

const server = new McpServer({ name: "wallpaper-engine", version: "0.1.4" });
const ok = (obj) => ({ content: [{ type: "text", text: typeof obj === "string" ? obj : JSON.stringify(obj, null, 2) }] });
const fail = (e) => ({ isError: true, content: [{ type: "text", text: String(e.message || e) }] });
const wrap = (fn) => async (args) => {
  try {
    return await fn(args || {});
  } catch (e) {
    return fail(e);
  }
};

server.registerTool(
  "we_status",
  {
    description: "Where Wallpaper Engine is installed, how many wallpapers it has, and wallpaper paths from live probes or saved configuration.",
    inputSchema: {},
  },
  wrap(async () => {
    const e = env();
    const all = allWallpapers();
    // Probe independently: an unused index must not hide a later display.
    // Bound total wait and keep saved location IDs separate from numeric indices.
    const current = [];
    const probes = [];
    for (let monitor = 0; monitor < 4; monitor++) {
      try {
        const file = await runControl("getWallpaper", monitorArgs(monitor), { timeout: 3000 });
        if (file) current.push({ monitor, path: file });
        probes.push({ monitor, result: file ? "live" : "empty" });
      } catch (err) {
        probes.push({ monitor, result: "error", error: err.message });
      }
    }
    const saved = current.length ? [] : selectedFromConfig(e.weDir);
    return ok({
      source: current.length ? "live" : saved.length ? "config" : "unknown",
      probes,
      folder: e.weDir,
      exe: e.exe || null,
      counts: { mine: all.filter((w) => w.source === "mine").length, workshop: all.filter((w) => w.source === "workshop").length, default: all.filter((w) => w.source === "default").length },
      current: current.length ? current : saved.length ? saved : "Couldn't read the current wallpaper (is Wallpaper Engine running?)",
    });
  })
);

server.registerTool(
  "we_list_wallpapers",
  {
    description: "List installed wallpapers (your own projects, Workshop subscriptions, built-ins). Filter by text or type (scene, video, web, application).",
    inputSchema: {
      source: z.enum(["all", "mine", "workshop", "default"]).default("all"),
      query: z.string().optional().describe("Matches title or tags, case-insensitive"),
      type: z.enum(["scene", "video", "web", "application"]).optional(),
      limit: z.number().int().min(1).max(500).default(60),
    },
  },
  wrap(async ({ source = "all", query, type, limit = 60 }) => {
    let list = allWallpapers();
    if (source !== "all") list = list.filter((w) => w.source === source);
    if (type) list = list.filter((w) => w.type === type);
    if (query) {
      const q = query.toLowerCase();
      list = list.filter((w) => w.title.toLowerCase().includes(q) || w.tags.some((t) => String(t).toLowerCase().includes(q)));
    }
    return ok({ total: list.length, wallpapers: list.slice(0, limit).map(({ path: _p, ...w }) => w) });
  })
);

server.registerTool(
  "we_get_wallpaper",
  {
    description: "Details of one wallpaper: its project.json (incl. user properties you can change with we_apply_properties) and its files.",
    inputSchema: { wallpaper: z.string().describe("Workshop id, project folder name, title, or full path") },
  },
  wrap(async ({ wallpaper }) => {
    const { dir } = resolveWallpaper(wallpaper);
    const files = fs.readdirSync(dir).slice(0, 200);
    const project = readProject(dir);
    return ok(project ? { path: dir, project, files } : { path: dir, project: null, files, note: "project.json is missing, invalid or over 4 MB." });
  })
);

server.registerTool(
  "we_set_wallpaper",
  {
    description: "Put a wallpaper on screen. Monitor is 0-based; leave it out for Wallpaper Engine's default.",
    inputSchema: {
      wallpaper: z.string().describe("Workshop id, project folder name, title, or full path to project.json / video file"),
      monitor: z.number().int().min(0).optional(),
    },
  },
  wrap(async ({ wallpaper, monitor }) => {
    const { file } = resolveWallpaper(wallpaper);
    await runControl("openWallpaper", ["-file", file, ...monitorArgs(monitor)]);
    const target = monitor ?? 0;
    let observed = "";
    try {
      observed = await runControl("getWallpaper", monitorArgs(target), { timeout: 3000 });
    } catch {
      // Failure to read back a path does not mean openWallpaper failed.
    }
    const verified = observed && path.relative(file, observed) === "";
    return ok(`Sent openWallpaper for ${file} on monitor ${target}. ` +
      (verified ? "Live path matches." : `Unverified. Live path: ${observed || "unavailable"}.`));
  })
);

server.registerTool(
  "we_control",
  {
    description: "Playback and desktop controls: pause, play, stop, mute, unmute, next (next in playlist), close (remove wallpaper), hide_icons, show_icons.",
    inputSchema: {
      action: z.enum(["pause", "play", "stop", "mute", "unmute", "next", "close", "hide_icons", "show_icons"]),
      monitor: z.number().int().min(0).optional().describe("Only for next/close"),
    },
  },
  wrap(async ({ action, monitor }) => {
    const map = { next: "nextWallpaper", close: "closeWallpaper", hide_icons: "hideIcons", show_icons: "showIcons" };
    const cmd = map[action] || action;
    const args = action === "next" || action === "close" ? monitorArgs(monitor) : [];
    await runControl(cmd, args);
    return ok(`Sent ${action}. Live state unverified.`);
  })
);

server.registerTool(
  "we_apply_properties",
  {
    description:
      "Change a running wallpaper's user properties live, e.g. {\"schemecolor\": \"1 0.5 0\", \"rate\": 10}. Colors are 'r g b' floats 0-1 (hex like #ff8800 is converted). Get property names from we_get_wallpaper.",
    inputSchema: {
      properties: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
      monitor: z.number().int().min(0).optional(),
    },
  },
  wrap(async ({ properties, monitor }) => {
    const fixed = {};
    for (const [k, v] of Object.entries(properties)) {
      if (!/^[A-Za-z0-9_.-]{1,64}$/.test(k)) throw new Error(`Invalid property name "${k}": use letters, digits, dots, dashes or underscores.`);
      fixed[k] = typeof v === "string" ? hexToWeColor(v) : v;
    }
    const json = JSON.stringify(fixed);
    // The value is passed inside RAW~(...)~END, so it must not be able to close that wrapper early.
    if (/~END/i.test(json)) throw new Error('Property values may not contain "~END".');
    // Wallpaper Engine wants the raw quotes. Node would escape them as \" on Windows, which it rejects with exit code 4.
    await runControl("applyProperties", ["-properties", `RAW~(${json})~END`, ...monitorArgs(monitor)], { verbatim: true });
    // Keep the legacy field as an echo. The CLI has no property readback.
    return ok({ applied: fixed, commandSent: true, verified: false });
  })
);

server.registerTool(
  "we_create_web_wallpaper",
  {
    description:
      "Create a new HTML/CSS/JS web wallpaper in your Wallpaper Engine 'myprojects' folder, optionally with user properties (sliders, colors, toggles) that show up in Wallpaper Engine's sidebar. " +
      "Each property is exposed to the page as CSS var --we-<key> and in a 'we-props' window event (detail = all values). " +
      "Never overwrites: if the folder exists, a numbered folder is made. Set apply=true to put it on screen right away.",
    inputSchema: {
      title: z.string().min(1),
      html: z.string().describe("Body markup or a full HTML document"),
      css: z.string().optional(),
      js: z.string().optional(),
      properties: z.array(PropSpec).optional(),
      apply: z.boolean().default(false),
      monitor: z.number().int().min(0).optional(),
    },
  },
  wrap(async ({ title, html, css, js, properties = [], apply = false, monitor }) => {
    const e = env();
    const keys = new Set(["schemecolor"]); // built-in property, added below
    for (const p of properties) {
      if (keys.has(p.key)) throw new Error(`Duplicate property key "${p.key}".`);
      keys.add(p.key);
    }
    fs.mkdirSync(e.myDir, { recursive: true });
    const base = slugify(title);
    let name = base;
    for (let n = 2; fs.existsSync(path.join(e.myDir, name)); n++) name = `${base}-${n}`;
    const dir = path.join(e.myDir, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "index.html"), injectTags(html, { css, js }));
    fs.writeFileSync(path.join(dir, "we-bridge.js"), BRIDGE_JS);
    if (css) fs.writeFileSync(path.join(dir, "style.css"), css);
    if (js) fs.writeFileSync(path.join(dir, "script.js"), js);
    const project = {
      title,
      type: "web",
      file: "index.html",
      general: { properties: { schemecolor: { order: 0, text: "ui_browse_properties_scheme_color", type: "color", value: "0.98 0.62 0.15" }, ...toWeProperties(properties) } },
    };
    fs.writeFileSync(path.join(dir, "project.json"), JSON.stringify(project, null, 2));
    let applied = false;
    if (apply) {
      try {
        await runControl("openWallpaper", ["-file", path.join(dir, "project.json"), ...monitorArgs(monitor)]);
        applied = true;
      } catch (err) {
        return ok({ created: dir, applied: false, verified: false, activationError: err.message,
          tip: "Project saved. Retry we_set_wallpaper with the created path." });
      }
    }
    return ok({ created: dir, applied, verified: false, tip: "Edit files with we_write_project_file, then we_set_wallpaper again to reload." });
  })
);

const MAX_TEXT_BYTES = 400_000;

// Stage both files on the target volume. The original remains intact if either
// staging or backup fails. Keep just the previous version per edited file.
function replaceText(target, content) {
  if (Buffer.byteLength(content) > MAX_TEXT_BYTES || content.includes("\0")) {
    throw new Error("Expected text up to 400 KB.");
  }
  const previous = fs.lstatSync(target, { throwIfNoEntry: false });
  if (previous && (!previous.isFile() || previous.size > MAX_TEXT_BYTES)) {
    throw new Error("Can only replace regular files up to 400 KB.");
  }
  const parent = path.dirname(target);
  fs.mkdirSync(parent, { recursive: true });
  const stage = fs.mkdtempSync(path.join(parent, ".we-edit-"));
  const backup = target + ".we-backup";
  try {
    const next = path.join(stage, "next");
    fs.writeFileSync(next, content);
    if (previous) {
      const old = path.join(stage, "previous");
      fs.copyFileSync(target, old);
      fs.renameSync(old, backup);
    }
    fs.renameSync(next, target);
    return previous ? backup : null;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

server.registerTool(
  "we_write_project_file",
  {
    description: "Write or replace one text file (400 KB max, previous version saved with .we-backup suffix) (html, css, js, json) inside one of YOUR projects in myprojects. Can't touch Workshop or built-in wallpapers.",
    inputSchema: {
      project: z.string().describe("Project folder name inside myprojects"),
      filename: z.string().describe("Relative path inside the project, e.g. style.css"),
      content: z.string(),
    },
  },
  wrap(async ({ project, filename, content }) => {
    const e = env();
    const dir = path.join(e.myDir, project);
    if (path.basename(project) !== project || !insideDir(dir, e.myDir) || !fs.existsSync(dir) || fs.lstatSync(dir).isSymbolicLink()) throw new Error(`No project "${project}" in myprojects.`);
    const target = path.join(dir, filename);
    if (!insideDir(target, dir)) throw new Error("Filename must stay inside the project folder.");
    if (!/\.(html?|css|js|mjs|json|txt|glsl|frag|vert|svg)$/i.test(target)) throw new Error("Only text files (html, css, js, json, glsl, svg, txt).");
    const backup = replaceText(target, content);
    return ok(`Wrote ${target}` + (backup ? `. Previous version: ${backup}` : ""));
  })
);

server.registerTool(
  "we_read_project_file",
  {
    description: "Read a text file from any installed wallpaper (yours, Workshop or built-in), e.g. to learn from or remix one.",
    inputSchema: { wallpaper: z.string(), filename: z.string() },
  },
  wrap(async ({ wallpaper, filename }) => {
    const { dir } = resolveWallpaper(wallpaper);
    const target = path.join(dir, filename);
    if (!insideDir(target, dir)) throw new Error("Filename must stay inside the wallpaper folder.");
    // Check size and type before reading: wallpapers contain .mp4/.pkg files that can be gigabytes.
    let stat;
    try {
      stat = fs.statSync(target);
    } catch {
      throw new Error(`No file "${filename}" in this wallpaper.`);
    }
    if (!stat.isFile()) throw new Error(`"${filename}" is not a regular file.`);
    if (stat.size > MAX_TEXT_BYTES) throw new Error("File is over 400 KB, too big to read here.");
    const buf = fs.readFileSync(target);
    if (buf.subarray(0, 8192).includes(0)) throw new Error(`"${filename}" looks like a binary file, not text.`);
    return ok(buf.toString("utf8"));
  })
);

await server.connect(new StdioServerTransport());

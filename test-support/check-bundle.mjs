// Inspect the unpacked archive through its declared stdio entry point.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { McpClient } from "./mcp-client.mjs";

const root = path.resolve(process.argv[2] || ".");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const expected = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
assert.equal(pkg.version, expected);
assert.equal(manifest.version, expected);
assert.equal(manifest.server.entry_point, pkg.main);
assert.equal(manifest.server.mcp_config.command, "node");
assert.deepEqual(manifest.server.mcp_config.args, ["${__dirname}/" + pkg.main]);

const client = await McpClient.start({ serverPath: path.join(root, pkg.main) });
try {
  assert.equal(client.serverInfo.version, expected);
  const names = (tools) => tools.map((t) => t.name).sort();
  assert.deepEqual(names(await client.listTools()), names(manifest.tools));
  console.log("Verified MCPB entry point, tools and version", expected);
} finally {
  await client.close();
}

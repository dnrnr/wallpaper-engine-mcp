// Minimal MCP stdio client: starts the real server and talks JSON-RPC to it,
// so the tests exercise exactly what Claude Desktop sees.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const SERVER = fileURLToPath(new URL("../server/index.js", import.meta.url));
const CALL_TIMEOUT_MS = 20_000;

export class McpClient {
  static async start({ env = {}, serverPath = SERVER } = {}) {
    const child = spawn(process.execPath, [serverPath], {
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const client = new McpClient(child);
    const init = await client.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "wallpaper-engine-mcp tests", version: "0" },
    });
    client.serverInfo = init.result?.serverInfo;
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    return client;
  }

  constructor(child) {
    this.child = child;
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = "";
    let buffer = "";

    child.stdout.on("data", (chunk) => {
      buffer += chunk.toString();
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        const resolve = message.id && this.pending.get(message.id);
        if (resolve) {
          this.pending.delete(message.id);
          resolve(message);
        }
      }
    });
    child.stderr.on("data", (chunk) => {
      this.stderr += chunk.toString();
    });
    child.on("exit", (code) => {
      for (const [, resolve] of this.pending) resolve({ exited: true, code, stderr: this.stderr });
      this.pending.clear();
    });
  }

  request(method, params) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out waiting for ${method}. Server stderr:\n${this.stderr}`));
      }, CALL_TIMEOUT_MS);
      this.pending.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  /** Calls a tool and returns { isError, text, json }. Throws if the server dies. */
  async call(name, args = {}) {
    const response = await this.request("tools/call", { name, arguments: args });
    if (response.exited) throw new Error(`Server exited (code ${response.code}) during ${name}. stderr:\n${response.stderr}`);
    if (response.error) return { isError: true, text: `RPC error: ${response.error.message}`, json: null };
    const text = response.result.content.map((c) => c.text).join("\n");
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { isError: !!response.result.isError, text, json };
  }

  async listTools() {
    const response = await this.request("tools/list", {});
    return response.result?.tools ?? [];
  }

  async close() {
    this.child.kill();
    await new Promise((resolve) => this.child.once("exit", resolve));
  }
}

# Wallpaper Engine MCP

Use any local MCP client that supports stdio to control [Wallpaper Engine](https://www.wallpaperengine.io/) on Windows: list your wallpapers, switch them, pause/mute, change a wallpaper's settings live, and build new HTML/CSS/JS web wallpapers.

It talks to Wallpaper Engine only through its official command line (`wallpaper64.exe -control ...`, see the [CLI docs](https://help.wallpaperengine.io/en/functionality/cli.html)). Wallpaper Engine has to be running.

This is an unofficial community project, not affiliated with Wallpaper Engine or its developers.

## Install

Run the server on the Windows PC running Wallpaper Engine. For WSL or remote clients, make sure the command starts Windows Node.js with a Windows path. A server running on a separate machine cannot control your desktop directly.

### Any MCP client (Codex, Antigravity, Claude Code, Cursor and others)

**1. Get the server.** Install [Git](https://git-scm.com/) and a current [Node.js](https://nodejs.org/) LTS release on Windows. In PowerShell, run:

```powershell
git clone https://github.com/dnrnr/wallpaper-engine-mcp.git
cd wallpaper-engine-mcp
npm ci --omit=dev
(Resolve-Path .\server\index.js).Path
```

The last line prints the path your client needs. The examples below use `C:/Tools/wallpaper-engine-mcp/server/index.js`, so swap in yours. Forward slashes work everywhere and avoid escaping problems in config files.

**2. Add it to your client.** Every client gets the same thing: run `node` with that path. Pick yours and merge the entry with any servers already in the file. `~` is your user folder (`%USERPROFILE%`).

| Client | Where the config goes | Format |
| --- | --- | --- |
| Codex (CLI and IDE extension) | `~/.codex/config.toml` | [Codex TOML](#codex) |
| Google Antigravity (app, IDE and CLI) | `~/.gemini/config/mcp_config.json` | [`mcpServers` JSON](#clients-that-use-mcpservers) |
| Gemini CLI | `~/.gemini/settings.json` | [`mcpServers` JSON](#clients-that-use-mcpservers) |
| Cursor | `~/.cursor/mcp.json` | [`mcpServers` JSON](#clients-that-use-mcpservers) |
| GitHub Copilot | `~/.copilot/mcp-config.json` | [`mcpServers` JSON](#clients-that-use-mcpservers) |
| Devin Local | `%APPDATA%/devin/mcp_config.json` | [`mcpServers` JSON](#clients-that-use-mcpservers) |
| Claude Code | Use the command | [Claude Code](#claude-code) |
| OpenCode | `~/.config/opencode/opencode.jsonc` | [OpenCode JSON](#opencode) |
| Hermes Agent | `~/.hermes/config.yaml` (possibly `%LOCALAPPDATA%/hermes/config.yaml` on native Windows) | [Hermes YAML](#hermes-agent) |
| T3 Code | **Settings > Tools** | [T3 Code](#t3-code) |

**3. Check it.** Restart the client or start a new session, then ask it to call `we_status`. That reports what it found without changing your wallpaper.

If it can't find Wallpaper Engine, set the environment variable `WE_DIR` for the server to the folder containing `wallpaper64.exe`. If your client can't find `node`, use the full path to `node.exe` as the command.

#### Clients that use `mcpServers`

```json
{
  "mcpServers": {
    "wallpaper_engine": {
      "command": "node",
      "args": ["C:/Tools/wallpaper-engine-mcp/server/index.js"]
    }
  }
}
```

To set `WE_DIR`, add `"env": { "WE_DIR": "D:/SteamLibrary/steamapps/common/wallpaper_engine" }` next to `args`.

Antigravity and Gemini CLI can also write the entry for you:

```powershell
agy mcp add wallpaper_engine node C:/Tools/wallpaper-engine-mcp/server/index.js
gemini mcp add --scope user wallpaper_engine node C:/Tools/wallpaper-engine-mcp/server/index.js
```

#### Codex

```toml
[mcp_servers.wallpaper_engine]
command = "node"
args = ["C:/Tools/wallpaper-engine-mcp/server/index.js"]
```

To set `WE_DIR`, add `env = { WE_DIR = "D:/SteamLibrary/steamapps/common/wallpaper_engine" }`.

#### Claude Code

```powershell
claude mcp add --scope user wallpaper_engine node C:/Tools/wallpaper-engine-mcp/server/index.js
```

#### OpenCode

For OpenCode 1.x:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "wallpaper_engine": {
      "type": "local",
      "command": ["node", "C:/Tools/wallpaper-engine-mcp/server/index.js"]
    }
  }
}
```

OpenCode 2 puts the `wallpaper_engine` entry one level deeper, under `mcp.servers`. Environment variables go in an `environment` object.

#### Hermes Agent

```yaml
mcp_servers:
  wallpaper_engine:
    command: node
    args: ["C:/Tools/wallpaper-engine-mcp/server/index.js"]
```

#### T3 Code

In **Settings > Tools**, add a local stdio server named `wallpaper_engine`. Set the command to `node` and add the script path as one argument. If your agent already loads it from its own configuration, skip the duplicate registration.

#### Something else

If a client supports local (stdio) MCP servers, it can run this one. Give it the command `node` and the script path as the only argument. Clients that only accept a remote URL won't work.

**Updating:** run `git pull` and `npm ci --omit=dev` in the folder, then restart the client.

### Claude Desktop (one-click extension)

1. Download `wallpaper-engine.mcpb` from the latest [Release](../../releases/latest), or build it (see below).
2. Claude Desktop → Settings → Extensions → drag the file in → Install. (Windows doesn't know the .mcpb file type, so double-clicking won't work.)
3. To update: Uninstall, drag the new file in, then fully quit and reopen Claude Desktop.
4. If Steam isn't in `C:\Program Files (x86)\Steam`, set the **Wallpaper Engine folder** option (the folder with `wallpaper64.exe`). Other Steam libraries are found automatically from `libraryfolders.vdf`.

Claude Desktop runs it with its own built-in Node, so you don't need Node installed.

## Checking changes and restoring files

- `we_status` probes monitors 0–3 independently. Empty replies and errors appear in `probes`. If there are no live paths, `source: "config"` means saved selections that may be stale. `unknown` means neither source returned paths.
- `we_set_wallpaper` checks for an immediate live path match. A different path or delayed switch stays unverified. Playback and property commands report dispatch only. The legacy `applied` property map echoes submitted values. The CLI cannot confirm live property values.
- If creation succeeds but activation fails, use `created` with `we_set_wallpaper` to retry. Check `activationError` before creating another copy.
- `we_write_project_file` accepts up to 400,000 bytes inside one project folder. Each replacement keeps one sibling backup. To undo, read e.g. `style.css.we-backup` with `we_read_project_file` and write its contents to `style.css`, then reopen the project. Subsequent edits rotate the backup. Avoid simultaneous edits in another editor.

## Tools

| Tool | What it does |
| --- | --- |
| `we_status` | Install folder, wallpaper counts, wallpaper paths with live/config/unknown source and probe results |
| `we_list_wallpapers` | Search your, Workshop and built-in wallpapers by text/type |
| `we_get_wallpaper` | A wallpaper's `project.json`, its user properties and files |
| `we_set_wallpaper` | Put a wallpaper on a monitor (0-based) |
| `we_control` | pause, play, stop, mute, unmute, next, close, hide_icons, show_icons |
| `we_apply_properties` | Change a running wallpaper's settings live (hex colors get converted) |
| `we_create_web_wallpaper` | New web wallpaper in `projects/myprojects/`, with optional sliders/colors/toggles |
| `we_write_project_file` | Edit a text file in one of **your** projects |
| `we_read_project_file` | Read a file from any installed wallpaper (to learn from / remix) |

## Web wallpapers it makes

`we_create_web_wallpaper` writes `index.html`, optional `style.css` / `script.js`, a `project.json`, and `we-bridge.js`.
The bridge turns every user property into a CSS variable and an event, so a wallpaper can just do:

```css
body { background: var(--we-accent); }
```
```js
addEventListener("we-props", (e) => { speed = e.detail.speed; });
```

Property types: `color` (hex or `"r g b"` 0–1), `slider` (min/max/step), `bool`, `combo` (options), `text`.

## Safety

- Writes only ever go inside `wallpaper_engine/projects/myprojects/`. Workshop and built-in wallpapers are read-only.
- Never overwrites a project: a second "Mango Tide" becomes `mango-tide-2`.
- Paths with `..` are refused. No shell is used (commands run through `execFile`).

## Development

```sh
npm install
npm test     # end-to-end tests, no Wallpaper Engine or Windows needed
npm run lint
npm start    # run the server on stdio, e.g. to poke at it from an MCP inspector
```

The tests do not talk to a real Wallpaper Engine. `test-support/fake-we.mjs` builds a throwaway install in the temp folder — a fake `wallpaper64.exe` shell script that records the `-control` arguments it receives, plus a few projects (including a deliberately corrupt `project.json`, oversized and binary files, and a symlink pointing out of a project). `test-support/mcp-client.mjs` starts the real server and drives it over MCP stdio, so a test failure means the tools themselves misbehave.

Windows runs the file and protocol checks, skipping tests that require a successful shell fake or its simulated failures. Linux also builds the MCPB and checks the unpacked entry point, handshake version and tool list. Before release, smoke-test the bundle in Claude Desktop on Windows with Wallpaper Engine running. Check monitor targeting, a visible live property change, a failed activation, and edit/restore on a disposable project.

## Build the .mcpb

```sh
npm install --omit=dev
npx @anthropic-ai/mcpb pack . wallpaper-engine.mcpb
```

## Not supported (Wallpaper Engine's CLI has no command for it)

Subscribing to Workshop items, editing scene wallpapers, uploading to the Workshop.

## License

MIT

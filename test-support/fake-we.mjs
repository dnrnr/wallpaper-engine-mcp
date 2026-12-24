// Builds a throwaway Wallpaper Engine layout on disk, so the tools can be tested
// without Wallpaper Engine or Windows: the "engine" is a tiny shell script that
// records the -control arguments it was given.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function createFakeInstall() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "we-mcp-test-"));
  const weDir = path.join(root, "steamapps", "common", "wallpaper_engine");
  const myDir = path.join(weDir, "projects", "myprojects");
  const defaultDir = path.join(weDir, "projects", "defaultprojects");
  const workshopDir = path.join(root, "workshop", "content", "431960");
  const outsideDir = path.join(root, "outside");
  const controlLog = path.join(root, "control.log");
  const exe = path.join(weDir, "wallpaper64.exe");

  const write = (file, body) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };

  // A healthy project of our own.
  write(path.join(myDir, "mine-a", "project.json"), JSON.stringify({ title: "Mine A", type: "web", tags: ["calm", "blue"], file: "index.html" }));
  write(path.join(myDir, "mine-a", "index.html"), "<!DOCTYPE html>\n<html>\n<head></head>\n<body><p>Mine A</p></body>\n</html>\n");
  write(path.join(myDir, "mine-a", "..foo"), "leading dots are a legal file name\n");
  write(path.join(myDir, "mine-a", "big.txt"), "a".repeat(900_000));
  write(path.join(myDir, "mine-a", "pic.mp4"), Buffer.from([0x00, 0xff, 0x00, 0x01, 0x02, 0x00]));

  // Workshop/user projects are untrusted data: every field has the wrong type.
  write(path.join(myDir, "broken", "project.json"), JSON.stringify({ title: 42, type: 123, tags: "rock", contentrating: 5 }));
  write(path.join(workshopDir, "111", "project.json"), JSON.stringify({ title: "Workshop One", type: "Scene", tags: ["dark", 7, null] }));
  write(path.join(defaultDir, "builtin", "project.json"), JSON.stringify({ title: "Builtin" }));

  // A project that a traversal escape would try to reach.
  write(path.join(outsideDir, "outside-project", "project.json"), JSON.stringify({ title: "Outside Project" }));

  const canRunExe = process.platform !== "win32";
  if (canRunExe) {
    write(
      exe,
      [
        "#!/bin/sh",
        `echo "$@" >> ${JSON.stringify(controlLog)}`,
        // Fail like Wallpaper Engine does: nonzero exit *and* output on stdout.
        `if [ "$2" = "closeWallpaper" ]; then echo "Command 'closeWallpaper' failed: no such monitor"; exit 1; fi`,
        'if [ "$2" = "openWallpaper" ] && [ "$6" = "9" ]; then echo "no such monitor"; exit 1; fi',
        'if [ "$2" = "getWallpaper" ]; then',
        '  if [ "$4" = "2" ] && [ -f "$WE_DIR/live" ]; then cat "$WE_DIR/live"; fi',
        '  exit 0',
        'fi',
        "echo ok",
        "",
      ].join("\n")
    );
    fs.chmodSync(exe, 0o755);
  } else {
    // No runnable wallpaper64.exe on Windows CI; the engine-facing tests skip themselves.
    write(exe, "");
  }

  // A symlink inside a project that points out of it (POSIX only).
  let symlinkCreated = false;
  try {
    fs.symlinkSync(outsideDir, path.join(myDir, "mine-a", "link-out"), "dir");
    symlinkCreated = true;
  } catch {}

  return {
    root,
    weDir,
    myDir,
    defaultDir,
    workshopDir,
    outsideDir,
    controlLog,
    exe,
    canRunExe,
    symlinkCreated,
    env: { WE_DIR: weDir, WE_EXE: exe, WE_WORKSHOP_DIR: workshopDir },
    controlArgs() {
      try {
        return fs.readFileSync(controlLog, "utf8").trim().split("\n").filter(Boolean);
      } catch {
        return [];
      }
    },
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

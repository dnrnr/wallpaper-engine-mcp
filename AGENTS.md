# Wallpaper Engine MCP

This Node.js server exposes Wallpaper Engine controls over MCP stdio. See README.md for setup and tools.

- Run npm ci and npm test before and after changes. The tests use test-support/fake-we.mjs.
- Limit wallpaper writes to projects/myprojects. Treat Workshop and built-in wallpapers as read-only.
- The maintainer uploads .mcpb releases after testing in Claude Desktop.

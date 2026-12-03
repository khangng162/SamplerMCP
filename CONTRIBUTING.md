# Contributing

1. Fork and clone, then `npm test` (needs Node 20+, no install step).
2. To try the plugin, run `node bin/sampler-mcp.js install-plugin` and restart Sampler. Sampler reloads the plugin when you toggle it in **Edit > Preferences > Plugins**.
3. Point your MCP client at your checkout: command `node`, args `["/path/to/sampler-mcp/bin/sampler-mcp.js"]`.
4. Keep changes small, follow [AGENTS.md](AGENTS.md), and add a test for new tools.
5. Note user-facing changes under `Unreleased` in [CHANGELOG.md](CHANGELOG.md).

Report bugs with your Sampler version, OS, and the tail of `%LOCALAPPDATA%/Adobe/Adobe Substance 3D Sampler/log.txt` (lines containing `SamplerMCP`).

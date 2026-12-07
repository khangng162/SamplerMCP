# Sampler MCP

[![CI](https://github.com/khangng162/SamplerMCP/actions/workflows/ci.yml/badge.svg)](https://github.com/khangng162/SamplerMCP/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/khangng162/SamplerMCP)](https://github.com/khangng162/SamplerMCP/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![M8ven Score](https://m8ven.ai/badge/mcp/khangng162-samplermcp-4nnwj6?v=697d76b3203a2368e05d89a9d70aed7f)](https://m8ven.ai/mcp/khangng162-samplermcp-4nnwj6?s=readme)

Let any MCP client drive **Adobe Substance 3D Sampler**: read the open project, tweak layers and filters, use library assets, change the viewport, export maps and look at the result.

```
You: The carbon looks flat. Make the light fibers glossier than the dark ones and show me.
Agent: list_layers → set_layer_parameters → import_textures → set_viewport_settings → get_viewport_screenshot
```

- **Live, not batch.** Works on the Sampler window you already have open; every change shows up in the viewport immediately.
- **Typed tools first.** Layers, parameters, filters, library assets, viewport, import and export, with validation. Raw Python inside Sampler is an escape hatch you switch on in Sampler itself.
- **Sees the result.** Captures the Sampler window so the agent can check its own work.
- **No dependencies.** Plain Node.js server and a small Python plugin. Nothing to build.

[Setup](#setup) · [Tools](#tools) · [How it works](#how-it-works) · [Security](#security) · [FAQ](#faq)

## Setup

Requires Substance 3D Sampler **6.0+** (tested on 6.0.4, Windows) and Node.js **20+**.

### 1. Get the code

```sh
git clone https://github.com/khangng162/SamplerMCP.git
```

No `npm install` needed: there are no dependencies.

### 2. Install the Sampler plugin

```sh
node SamplerMCP/bin/sampler-mcp.js install-plugin
```

This copies `SamplerMCP` into `Documents/Adobe/Adobe Substance 3D Sampler/plugins` (it resolves OneDrive-redirected Documents on Windows). Use `--dir <folder>` to pick another plugins folder.

Manual install: download `SamplerMCP-plugin.zip` from the latest [release](../../releases), unzip it into that `plugins` folder.

### 3. Add the server to your MCP client

Add this server entry to your MCP client's configuration, with the full path to your clone:

```json
{
	"mcpServers": {
		"sampler": { "command": "node", "args": ["C:/path/to/SamplerMCP/bin/sampler-mcp.js"] }
	}
}
```

### 4. Connect

Restart Sampler. If the plugin is off, enable it under **Edit > Preferences > Plugins**. A **SamplerMCP** panel shows the connection status. Then ask your agent to run `ping`.

### Updating

Run `git pull` in your clone, re-run `install-plugin`, then restart Sampler and your MCP client. The server and plugin must be the same version.

## Tools

Typed tools cover the everyday loop: inspect, tweak, import, export, look. Raw Python is an opt-in escape hatch.

| Tool | What it does |
| --- | --- |
| `ping` | Checks that Sampler is open and the plugin answers. |
| `get_project_info` | Project path, selected asset, assets with resolution and layer names. |
| `list_layers` | Layer stack bottom to top: index, name, type, channels it applies to. |
| `get_layer_parameters` | A layer's parameters with identifier, value, range, default, enum options, component labels. |
| `set_layer_parameters` | Set parameters by identifier, range-checked; returns before/after. |
| `list_filters` / `add_filter` | Filters Sampler offers, and inserting one into the stack. |
| `search_library` | Search the asset libraries: materials, texture generators or filters. |
| `add_library_material` | Insert a library material (e.g. a car paint or carbon weave) as a layer. |
| `import_textures` | New layer from image files, one per usage (basecolor, roughness, metallic, ...). |
| `remove_layer` | Delete a layer. Needs `confirm=true`. |
| `export_material` | Export maps, wait until files are written, return the file list. |
| `save_project` | Save in place (`confirm=true`) or to a new `.ssa`. |
| `get_viewport_settings` | Preview mesh, environment HDRI, light rotation/intensity, shadows, ground plane, camera FOV, tiling of the selected asset, plus the built-in meshes and HDRIs. *Experimental.* |
| `set_viewport_settings` | Change those without opening any panel. All values are validated before anything is written. *Experimental.* |
| `get_viewport_screenshot` | PNG of the Sampler window so the agent can check its work. |
| `execute_sampler_code` | Arbitrary Python inside Sampler. Off until you click **Allow raw Python** in the SamplerMCP panel; resets when Sampler restarts. |

Layers are addressed by `layer_index` plus an optional `layer_name`; if the name no longer matches (the stack changed), the call fails instead of editing the wrong layer.

### Configuration

| Variable | Default | Effect |
| --- | --- | --- |
| `SAMPLER_MCP_EXPORT_ROOTS` | unset | Folders `export_material` and `save_project` may write to (`;` on Windows, `:` elsewhere). Unset disables them. |
| `SAMPLER_MCP_IMPORT_ROOTS` | unset | Folders `import_textures` may read from. Unset disables it. |
| `SAMPLER_MCP_PORT` | `9877` | Bridge port; set the same value where Sampler runs. |

```json
{
	"mcpServers": {
		"sampler": {
			"command": "node",
			"args": ["C:/path/to/SamplerMCP/bin/sampler-mcp.js"],
			"env": { "SAMPLER_MCP_EXPORT_ROOTS": "D:/Materials", "SAMPLER_MCP_IMPORT_ROOTS": "D:/Materials" }
		}
	}
}
```

Sampler ships its full Python API reference at `<Sampler install>/Resources/pythonapi-doc/html/index.html`.

## How it works

```
MCP client ──stdio──▶ sampler-mcp (Node) ──TCP 127.0.0.1:9877──▶ SamplerMCP plugin (Python, inside Sampler)
```

- The plugin listens on `127.0.0.1:9877` from a background thread and writes a fresh token to `~/.sampler-mcp/token-9877` each time it starts.
- Each request is one JSON line `{"token", "op", "params"}`. Tools name an operation that the plugin implements; no code travels over the socket.
- The plugin queues the operation and hands it to Sampler's GUI thread through a queued Qt signal, because the Sampler API must not be called from other threads.
- The reply is one JSON line `{"ok", "result", "stdout"}` or `{"ok": false, "error"}`.
- On plugin reload the previous listener is closed first, so the port never holds two servers.

Set `SAMPLER_MCP_PORT` in both the MCP server's environment and Sampler's environment to use another port.

## Security

- The plugin runs named operations only. Raw Python needs a click in Sampler's own panel.
- Requests need the per-session token; web pages and other machines cannot reach the plugin.
- Exports and imports are off until you list allowed folders; existing files are kept unless `overwrite=true`.
- Destructive tools (`remove_layer`, saving over a project) need `confirm=true`.

Details and limits in [SECURITY.md](SECURITY.md).

## FAQ

**`Cannot reach Substance 3D Sampler`**: Sampler is closed, the plugin is disabled, or another app holds port 9877. The SamplerMCP panel shows `Port 9877 busy` in the last case.

**A request hangs**: Sampler's main thread is busy (a long compute or a modal dialog). Requests time out after 5 minutes.

**Can it change the environment light, mesh or camera?** Yes, through `set_viewport_settings`. Sampler's Python API does not expose the viewport, so these tools read and write Sampler's internal per-asset viewport settings. They are tested on Sampler 6.0.4 and may stop working after a Sampler update. The free orbit camera position is not reachable: `point_of_view` snaps to preset views and the previous orbit is lost.

**macOS?** The plugin uses only Qt and the standard library, so it should work, but it is only tested on Windows.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Architecture notes for humans and agents are in [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE). Not affiliated with or endorsed by Adobe. Substance 3D Sampler is a trademark of Adobe.

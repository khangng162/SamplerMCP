# AGENTS.md

Notes for anyone (human or agent) changing this repo.

## Layout

- `bin/sampler-mcp.js` CLI entry: starts the stdio MCP server, or `install-plugin`.
- `src/server.js` JSON-RPC over stdio (initialize, ping, tools/list, tools/call). No SDK on purpose: zero dependencies.
- `src/tools.js` Tool specs. Each tool validates its arguments, then calls a named op with `callSampler(op, params)`. No Python lives here.
- `src/config.js` Env-driven export/import root allowlists (`approvedPath`).
- `src/bridge.js` One TCP request per call: `{token, op, params}` in, a JSON line out. Reads the token from `~/.sampler-mcp/token-<port>` on every call.
- `src/install.js` Copies `plugin/SamplerMCP` into the user's Sampler plugins folder.
- `plugin/SamplerMCP/` The Sampler plugin: `SamplerMCP.py` (server, token, dispatcher and every `op_*` function; `OPS` maps `op_name` to `name`), `SamplerMCP.qml` (status panel and the raw Python switch), `config.json`, icon.

A new tool needs an `op_*` function in the plugin and a spec in `src/tools.js`; ship both together.
- `test/` `node --test` suites. They start a fake Sampler on a random port, so they run without Sampler.
- `scripts/pack-plugin.js` Builds `dist/SamplerMCP-plugin.zip` for releases.

## Rules that keep Sampler from crashing

- Never call `substance_sampler` from the socket thread. Queue the job and wake the GUI thread with the queued `Dispatcher.wake` signal.
- Plugin state lives on `sys._sampler_mcp` so a reload closes the old socket. Bind with `SO_EXCLUSIVEADDRUSE`; never `SO_REUSEADDR` on Windows.
- Do not block the GUI thread waiting on an export or computation from inside a request; start it and poll from the client.

## Sampler API quirks

- `Asset.get_layers()` is bottom-to-top, but `Asset.remove_layer(i)` counts from the top. Tools expose bottom-to-top indexes and convert.
- `Asset.export_material` returns before files are written; poll the folder.
- Library `Resource`s expose only `name`, names repeat across libraries, and `repr()` contains non-UTF-8 bytes. Pick by name + occurrence.
- `import_images(..., use_as_environment)` does not create an environment light.
- The viewport is not in the public API. `Viewport3D` owns an `Alg::Renderers::Impl::RendererParameters` object whose `contextSettings` (`Alg::Settings::PerAssetContextUserSettings`) holds per-asset settings in UI units (`environmentRotation`, `environmentLogExposure`, `meshPath`, `cameraFov`, ...). Writing those updates the renderer and the Light panel. The renderer's own `environmentRotation` is offset by -90 degrees; never write it directly. Built-in assets live at `qrc:/meshes/*.usdc` and `qrc:/hdri/*.exr`.
- Walking the item tree can hit items destroyed mid-walk; check `shiboken6.isValid` and catch `RuntimeError`.
- Keep the `topLevelWindows()` list in a variable for the whole walk. If the window wrappers are collected, PySide reports their `contentItem()` as already deleted and the walk finds nothing.

## Conventions

- Node 20+, ESM, tabs, no runtime dependencies.
- Python 3.11 (Sampler's embedded interpreter), tabs, standard library + PySide6 only.
- A new tool needs a test in `test/` against the fake Sampler.

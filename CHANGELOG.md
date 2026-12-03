# Changelog

## 0.1.0

- Typed tools: project info, layers and parameters, filters, library search and materials, texture import, layer removal, export, save, viewport settings and screenshots.
- The plugin only runs named operations. Raw Python (`execute_sampler_code`) works only after the user turns it on in the SamplerMCP panel, until Sampler restarts.
- Every request carries a per-session token that the plugin writes to `~/.sampler-mcp/token-<port>`; non-JSON (e.g. HTTP) requests, oversized requests and slow senders are dropped.
- Export/import limited to `SAMPLER_MCP_EXPORT_ROOTS` / `SAMPLER_MCP_IMPORT_ROOTS`; no overwrite without `overwrite=true`; `confirm=true` for destructive tools.
- `install-plugin` command that finds OneDrive-redirected Documents on Windows.
- Plugin runs requests on Sampler's GUI thread and closes its old listener on reload.

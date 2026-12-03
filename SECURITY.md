# Security

The SamplerMCP plugin listens on `127.0.0.1` only, so other machines cannot reach it. Local programs are kept out as follows:

- **Named operations only.** The plugin runs a fixed set of operations (`list_layers`, `set_viewport`, ...). Arbitrary Python runs only after you click **Allow raw Python** in the SamplerMCP panel, and it switches off again when Sampler restarts.
- **Token.** On every start the plugin writes a random 256-bit token to `~/.sampler-mcp/token-<port>` (one short line, overwritten each time). Requests without the matching token are refused.
- **No browser access.** Anything that is not a single JSON line, such as an HTTP request from a web page, is dropped without a reply. Requests over 1 MB, or that take over 10 seconds to arrive, are dropped too.
- **Server-side gates.** File tools only touch folders listed in `SAMPLER_MCP_EXPORT_ROOTS` / `SAMPLER_MCP_IMPORT_ROOTS`, and destructive tools need `confirm=true`.

Limit: a program running under your own user account can read the token file and send the same named operations your agent can. Such a program can already do anything your account can, so treat it as a compromised machine, not a plugin problem.

- Only connect MCP clients and agents you trust.
- Leave **Allow raw Python** off unless you need it.
- Do not expose the port through port forwarding, tunnels or a reverse proxy.

Report vulnerabilities privately through GitHub's **Report a vulnerability** (Security tab) instead of a public issue.

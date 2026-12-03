import { readFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

export const DEFAULT_PORT = Number(process.env.SAMPLER_MCP_PORT || 9877);

export const tokenFile = (port) => path.join(os.homedir(), ".sampler-mcp", `token-${port}`);

const unreachable = (port, reason) =>
	new Error(
		`Cannot reach Substance 3D Sampler on 127.0.0.1:${port}. ` +
			`Open Sampler and make sure the SamplerMCP plugin is enabled (${reason}).`
	);

// The plugin writes a fresh token on every start, so it is read per call.
export function callSampler(op, params = {}, { port = DEFAULT_PORT, timeoutMs = 310_000 } = {}) {
	return new Promise((resolve, reject) => {
		let token;
		try {
			token = readFileSync(tokenFile(port), "utf8").trim();
		} catch {
			return reject(unreachable(port, `no token at ${tokenFile(port)}`));
		}
		const socket = net.createConnection({ host: "127.0.0.1", port });
		let data = "";
		socket.setEncoding("utf8");
		socket.setTimeout(timeoutMs);
		socket.on("connect", () => socket.write(JSON.stringify({ token, op, params }) + "\n"));
		socket.on("data", (chunk) => (data += chunk));
		socket.on("timeout", () => socket.destroy(new Error("Sampler did not answer in time")));
		socket.on("end", () => {
			try {
				resolve(JSON.parse(data));
			} catch {
				reject(new Error("Unreadable response from Sampler: " + data.slice(0, 200)));
			}
		});
		socket.on("error", (e) => reject(unreachable(port, e.message)));
	});
}

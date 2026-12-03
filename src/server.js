import readline from "node:readline";
import { tools } from "./tools.js";

const VERSION = "0.1.0";

function send(message) {
	process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
}

async function handle({ id, method, params }) {
	switch (method) {
		case "initialize":
			return send({
				id,
				result: {
					protocolVersion: params?.protocolVersion || "2025-06-18",
					capabilities: { tools: {} },
					serverInfo: { name: "sampler-mcp", version: VERSION },
				},
			});
		case "ping":
			return send({ id, result: {} });
		case "tools/list":
			return send({ id, result: { tools: tools.map(({ run, ...spec }) => spec) } });
		case "tools/call": {
			const tool = tools.find((t) => t.name === params?.name);
			if (!tool) return send({ id, error: { code: -32602, message: `Unknown tool: ${params?.name}` } });
			try {
				return send({ id, result: await tool.run(params.arguments ?? {}) });
			} catch (e) {
				return send({ id, result: { content: [{ type: "text", text: e.message }], isError: true } });
			}
		}
		default:
			if (id !== undefined) send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
	}
}

export function startServer() {
	readline.createInterface({ input: process.stdin }).on("line", (line) => {
		if (!line.trim()) return;
		let message;
		try {
			message = JSON.parse(line);
		} catch {
			return send({ id: null, error: { code: -32700, message: "Parse error" } });
		}
		handle(message);
	});
}

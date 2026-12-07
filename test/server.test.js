import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const TOKEN = "test-token";

function fakeSampler(reply) {
	const received = [];
	const server = net.createServer((socket) => {
		let data = "";
		// Windows resets the connection when the test kills the server process mid-close.
		socket.on("error", () => {});
		socket.on("data", (chunk) => {
			data += chunk;
			if (data.endsWith("\n")) {
				const request = JSON.parse(data);
				received.push(request);
				const response = request.token === TOKEN ? reply(request) : { ok: false, error: "Token rejected" };
				socket.end(JSON.stringify(response) + "\n");
			}
		});
	});
	return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, received, port: server.address().port })));
}

function fakeHome(port, token = TOKEN) {
	const home = mkdtempSync(path.join(os.tmpdir(), "sampler-mcp-home-"));
	if (token !== null) {
		mkdirSync(path.join(home, ".sampler-mcp"));
		writeFileSync(path.join(home, ".sampler-mcp", `token-${port}`), token);
	}
	return home;
}

function rpc(port, messages, { env = {}, token = TOKEN } = {}) {
	const home = fakeHome(port, token);
	const child = spawn(process.execPath, ["bin/sampler-mcp.js"], {
		env: { ...process.env, HOME: home, USERPROFILE: home, SAMPLER_MCP_PORT: String(port), SAMPLER_MCP_EXPORT_ROOTS: "", SAMPLER_MCP_IMPORT_ROOTS: "", ...env },
	});
	const replies = [];
	let buffer = "";
	return new Promise((resolve) => {
		child.stdout.on("data", (chunk) => {
			buffer += chunk;
			const lines = buffer.split("\n");
			buffer = lines.pop();
			replies.push(...lines.map((l) => JSON.parse(l)));
			if (replies.length === messages.length) {
				child.kill();
				resolve(replies.sort((a, b) => a.id - b.id));
			}
		});
		messages.forEach((m, i) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i + 1, ...m }) + "\n"));
	});
}

const callTool = (name, args = {}) => ({ method: "tools/call", params: { name, arguments: args } });
const ok = (result) => () => ({ ok: true, result, stdout: "" });

test("lists the typed tools", async () => {
	const sampler = await fakeSampler(ok(null));
	const [init, list] = await rpc(sampler.port, [{ method: "initialize", params: {} }, { method: "tools/list" }]);
	sampler.server.close();
	assert.equal(init.result.serverInfo.name, "sampler-mcp");
	const names = list.result.tools.map((t) => t.name);
	for (const name of ["list_layers", "set_layer_parameters", "search_library", "add_library_material", "get_viewport_settings", "set_viewport_settings", "export_material", "execute_sampler_code"]) {
		assert.ok(names.includes(name), name);
	}
	assert.ok(list.result.tools.every((t) => !("run" in t)));
});

test("typed tools send a named op with the token, never code", async () => {
	const sampler = await fakeSampler(ok({ roughness_parameters: { before: [0.5], after: [0.1] } }));
	const evil = '"); import os; os.remove("x"); ("';
	const [res] = await rpc(sampler.port, [callTool("set_layer_parameters", { layer_index: 2, layer_name: evil, values: { a: 1 } })]);
	sampler.server.close();
	assert.equal(res.result.isError, undefined);
	const [request] = sampler.received;
	assert.deepEqual(Object.keys(request).sort(), ["op", "params", "token"]);
	assert.equal(request.op, "set_layer_parameters");
	assert.equal(request.token, TOKEN);
	assert.equal(request.params.name, evil);
});

test("a wrong or missing token is refused", async () => {
	const sampler = await fakeSampler(ok("pong"));
	const [wrong] = await rpc(sampler.port, [callTool("ping")], { token: "stale" });
	const [missing] = await rpc(sampler.port, [callTool("ping")], { token: null });
	sampler.server.close();
	assert.match(wrong.result.content[0].text, /Token rejected/);
	assert.match(missing.result.content[0].text, /no token at/);
	assert.equal(sampler.received.length, 1);
});

test("execute_sampler_code is forwarded to the plugin, which decides", async () => {
	const sampler = await fakeSampler(({ op }) => (op === "execute" ? { ok: false, error: "PermissionError: Raw Python is off" } : { ok: true }));
	const [res] = await rpc(sampler.port, [callTool("execute_sampler_code", { code: "result = 1 + 1" })]);
	sampler.server.close();
	assert.equal(res.result.isError, true);
	assert.match(res.result.content[0].text, /Raw Python is off/);
	assert.equal(sampler.received[0].params.code, "result = 1 + 1");
});

test("file tools stay inside approved roots and destructive tools need confirm", async () => {
	const sampler = await fakeSampler(ok([]));
	const root = mkdtempSync(path.join(os.tmpdir(), "sampler-mcp-"));
	const inside = path.join(root, "r.png");
	writeFileSync(inside, "x");
	const [noRoots, outside, allowed, unconfirmed] = await rpc(
		sampler.port,
		[
			callTool("export_material", { folder: os.tmpdir() }),
			callTool("import_textures", { textures: { roughness: path.join(os.tmpdir(), "r.png") } }),
			callTool("import_textures", { textures: { roughness: inside } }),
			callTool("remove_layer", { layer_index: 1, layer_name: "x" }),
		],
		{ env: { SAMPLER_MCP_IMPORT_ROOTS: root } }
	);
	sampler.server.close();
	assert.match(noRoots.result.content[0].text, /export is disabled/);
	assert.match(outside.result.content[0].text, /outside SAMPLER_MCP_IMPORT_ROOTS/);
	assert.equal(allowed.result.isError, undefined);
	assert.match(unconfirmed.result.content[0].text, /confirm=true/);
	assert.equal(sampler.received.length, 1);
});

test("plugin errors and an unreachable Sampler come back as tool errors", async () => {
	const sampler = await fakeSampler(() => ({ ok: false, error: "ValueError: boom", stdout: "" }));
	const port = sampler.port;
	const [failed] = await rpc(port, [callTool("list_layers")]);
	sampler.server.close();
	assert.equal(failed.result.isError, true);
	assert.match(failed.result.content[0].text, /boom/);
	const [offline] = await rpc(port, [callTool("ping")]);
	assert.match(offline.result.content[0].text, /Cannot reach Substance 3D Sampler/);
});

test("every tool declares all four hints, and read-only tools are never destructive", async () => {
	const [list] = await rpc(1, [{ method: "tools/list" }]);
	for (const { name, annotations } of list.result.tools) {
		for (const hint of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
			assert.equal(typeof annotations?.[hint], "boolean", `${name}.${hint}`);
		}
		assert.ok(!(annotations.readOnlyHint && annotations.destructiveHint), name);
	}
});

test("each tool reaches its own plugin op", async () => {
	const root = mkdtempSync(path.join(os.tmpdir(), "sampler-mcp-"));
	const image = path.join(root, "r.png");
	writeFileSync(image, "x");
	const sampler = await fakeSampler(({ op }) => {
		if (op === "export_material") writeFileSync(path.join(root, "m_roughness.png"), "x");
		return { ok: true, result: op, stdout: "" };
	});
	const cases = [
		["ping", {}, "ping"],
		["get_project_info", {}, "project_info"],
		["list_layers", {}, "list_layers"],
		["get_layer_parameters", { layer_index: 0 }, "get_layer_parameters"],
		["set_layer_parameters", { layer_index: 0, values: {} }, "set_layer_parameters"],
		["list_filters", {}, "list_filters"],
		["add_filter", { filter: "Equalize" }, "add_filter"],
		["search_library", { query: "carbon" }, "search_library"],
		["add_library_material", { material: "Asphalt" }, "add_library_material"],
		["import_textures", { textures: { roughness: image } }, "import_textures"],
		["remove_layer", { layer_index: 0, layer_name: "x", confirm: true }, "remove_layer"],
		["export_material", { folder: root }, "export_material"],
		["save_project", { confirm: true }, "save_project"],
		["get_viewport_settings", {}, "get_viewport"],
		["set_viewport_settings", { values: {} }, "set_viewport"],
		["get_viewport_screenshot", {}, "screenshot"],
		["execute_sampler_code", { code: "result = 1" }, "execute"],
	];
	const [list, ...replies] = await rpc(sampler.port, [{ method: "tools/list" }, ...cases.map(([name, args]) => callTool(name, args))], {
		env: { SAMPLER_MCP_IMPORT_ROOTS: root, SAMPLER_MCP_EXPORT_ROOTS: root },
	});
	sampler.server.close();
	assert.deepEqual(list.result.tools.map((t) => t.name).sort(), cases.map(([name]) => name).sort());
	assert.deepEqual(sampler.received.map((r) => r.op).sort(), cases.map(([, , op]) => op).sort());
	replies.forEach((reply, i) => assert.equal(reply.result.isError, undefined, cases[i][0]));
});

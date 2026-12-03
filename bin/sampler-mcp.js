#!/usr/bin/env node
import { installPlugin } from "../src/install.js";
import { startServer } from "../src/server.js";

const [command, ...args] = process.argv.slice(2);

if (command === "install-plugin") {
	const dirFlag = args.indexOf("--dir");
	const dest = installPlugin(dirFlag >= 0 ? args[dirFlag + 1] : undefined);
	console.log(`Installed SamplerMCP plugin to ${dest}`);
	console.log("Restart Substance 3D Sampler, then enable it under Edit > Preferences > Plugins if it is off.");
} else if (command === "--help" || command === "-h") {
	console.log("Usage:\n  sampler-mcp                    start the MCP server (stdio)\n  sampler-mcp install-plugin [--dir <plugins folder>]");
} else {
	startServer();
}

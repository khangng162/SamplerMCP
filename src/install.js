import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PLUGIN_NAME = "SamplerMCP";
const PLUGIN_SOURCE = fileURLToPath(new URL(`../plugin/${PLUGIN_NAME}`, import.meta.url));

// Windows may redirect Documents (OneDrive), so ask the shell instead of assuming ~/Documents.
function documentsDir() {
	if (process.platform === "win32") {
		try {
			return execFileSync("powershell", ["-NoProfile", "-Command", "[Environment]::GetFolderPath('MyDocuments')"], {
				encoding: "utf8",
			}).trim();
		} catch {}
	}
	return path.join(os.homedir(), "Documents");
}

export function defaultPluginsDir() {
	return path.join(documentsDir(), "Adobe", "Adobe Substance 3D Sampler", "plugins");
}

export function installPlugin(targetDir = defaultPluginsDir()) {
	const dest = path.join(targetDir, PLUGIN_NAME);
	if (!existsSync(targetDir)) mkdirSync(targetDir, { recursive: true });
	cpSync(PLUGIN_SOURCE, dest, { recursive: true, force: true });
	return dest;
}

import path from "node:path";

function roots(name) {
	return (process.env[name] || "")
		.split(path.delimiter)
		.map((p) => p.trim())
		.filter(Boolean)
		.map((p) => path.resolve(p));
}

export const config = {
	exportRoots: roots("SAMPLER_MCP_EXPORT_ROOTS"),
	importRoots: roots("SAMPLER_MCP_IMPORT_ROOTS"),
};

function isInside(file, root) {
	const rel = path.relative(root, file);
	return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function approvedPath(file, kind) {
	const list = kind === "export" ? config.exportRoots : config.importRoots;
	const envName = kind === "export" ? "SAMPLER_MCP_EXPORT_ROOTS" : "SAMPLER_MCP_IMPORT_ROOTS";
	if (list.length === 0) throw new Error(`${kind} is disabled. Set ${envName} to the folders the agent may use.`);
	const resolved = path.resolve(file);
	if (!list.some((root) => isInside(resolved, root))) {
		throw new Error(`${resolved} is outside ${envName} (${list.join(", ")}).`);
	}
	return resolved;
}

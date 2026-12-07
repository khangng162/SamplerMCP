import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { callSampler } from "./bridge.js";
import { approvedPath } from "./config.js";

const text = (value) => ({
	content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 1) }],
});

function unwrap(response) {
	if (!response.ok) {
		return { ...text(response.error + (response.stdout ? "\n--- stdout ---\n" + response.stdout : "")), isError: true };
	}
	return text(response.stdout ? { result: response.result, stdout: response.stdout } : response.result);
}

const call = async (op, params) => unwrap(await callSampler(op, params));

function requireConfirm(args, what) {
	if (args.confirm !== true) throw new Error(`${what} needs confirm=true.`);
}

const forwardSlashes = (p) => p.replaceAll("\\", "/");

const assetArg = { type: "string", description: "Asset name. Defaults to the selected asset." };
const layerArgs = {
	asset: assetArg,
	layer_index: { type: "integer", minimum: 0, description: "Index from list_layers (0 = bottom of the stack)." },
	layer_name: { type: "string", description: "Expected layer name; the call fails if the stack changed." },
};
const layerParams = ({ asset, layer_index, layer_name }) => ({ asset: asset ?? null, index: layer_index, name: layer_name ?? null });

async function waitForExport(dir, startedAt, timeoutMs) {
	let last = -1;
	let stableSince = Date.now();
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const files = existsSync(dir)
			? readdirSync(dir)
					.map((f) => path.join(dir, f))
					.filter((f) => statSync(f).isFile() && statSync(f).mtimeMs >= startedAt - 1000)
			: [];
		const size = files.reduce((n, f) => n + statSync(f).size, 0);
		if (files.length > 0 && size === last && Date.now() - stableSince > 1500) return files;
		if (size !== last) {
			last = size;
			stableSince = Date.now();
		}
		await new Promise((r) => setTimeout(r, 500));
	}
	return null;
}

const hints = (readOnlyHint, destructiveHint, idempotentHint, openWorldHint = false) => ({
	readOnlyHint,
	destructiveHint,
	idempotentHint,
	openWorldHint,
});
const READ = hints(true, false, true);
const ADD = hints(false, false, false);
const OVERWRITE = hints(false, true, true);
const REMOVE = hints(false, true, false);
const ANYTHING = hints(false, true, false, true);

export const tools = [
	{
		name: "ping",
		annotations: READ,
		description: "Check that Substance 3D Sampler is open and the SamplerMCP plugin answers.",
		inputSchema: { type: "object", properties: {} },
		run: async () => {
			const res = await callSampler("ping");
			return res.ok ? text("Sampler is connected.") : unwrap(res);
		},
	},
	{
		name: "get_project_info",
		annotations: READ,
		description: "Project path, selected asset, and every asset with its resolution and layer stack.",
		inputSchema: { type: "object", properties: {} },
		run: () => call("project_info"),
	},
	{
		name: "list_layers",
		annotations: READ,
		description: "Layer stack of an asset, bottom to top, with index, type and the channels each layer applies to.",
		inputSchema: { type: "object", properties: { asset: assetArg } },
		run: ({ asset }) => call("list_layers", { asset: asset ?? null }),
	},
	{
		name: "get_layer_parameters",
		annotations: READ,
		description: "Parameters of one layer with identifier, current value, range, default, enum options and component labels.",
		inputSchema: { type: "object", properties: layerArgs, required: ["layer_index"] },
		run: (args) => call("get_layer_parameters", layerParams(args)),
	},
	{
		name: "set_layer_parameters",
		annotations: OVERWRITE,
		description:
			"Set layer parameters by identifier, e.g. {\"roughness_parameters\": [0.15, 0.5, 0.4]}. Values are range-checked before anything is written; image parameters are refused (use import_textures).",
		inputSchema: {
			type: "object",
			properties: { ...layerArgs, values: { type: "object", description: "identifier -> value" } },
			required: ["layer_index", "values"],
		},
		run: (args) => call("set_layer_parameters", { ...layerParams(args), values: args.values }),
	},
	{
		name: "list_filters",
		annotations: READ,
		description: "Names of the filters that add_filter accepts.",
		inputSchema: { type: "object", properties: {} },
		run: () => call("list_filters"),
	},
	{
		name: "add_filter",
		annotations: ADD,
		description: "Insert a filter (name from list_filters) into an asset's stack at a position.",
		inputSchema: {
			type: "object",
			properties: {
				asset: assetArg,
				filter: { type: "string" },
				position: { type: "integer", minimum: 0, description: "Stack position; defaults to the top." },
			},
			required: ["filter"],
		},
		run: ({ asset, filter, position }) => call("add_filter", { asset: asset ?? null, filter, position: position ?? null }),
	},
	{
		name: "search_library",
		annotations: READ,
		description:
			"Search Sampler's asset libraries by name. kind: material, generator or filter. The same name can appear several times (one per library); `occurrence` tells them apart for add_library_material.",
		inputSchema: {
			type: "object",
			properties: {
				kind: { type: "string", enum: ["material", "generator", "filter"], default: "material" },
				query: { type: "string", description: "Case-insensitive substring; empty lists everything." },
			},
		},
		run: ({ kind = "material", query = "" }) => call("search_library", { kind, query }),
	},
	{
		name: "add_library_material",
		annotations: ADD,
		description:
			"Insert a library material (name from search_library) as a layer. Use `occurrence` when the name appears more than once.",
		inputSchema: {
			type: "object",
			properties: {
				asset: assetArg,
				material: { type: "string" },
				occurrence: { type: "integer", minimum: 0, default: 0 },
				position: { type: "integer", minimum: 0, description: "Insert above this index; defaults to the top." },
			},
			required: ["material"],
		},
		run: ({ asset, material, occurrence = 0, position }) =>
			call("add_library_material", { asset: asset ?? null, material, occurrence, position: position ?? null }),
	},
	{
		name: "import_textures",
		annotations: ADD,
		description:
			"Add a layer from image files, one per usage, e.g. {\"roughness\": \"C:/maps/r.png\", \"metallic\": \"C:/maps/m.png\"}. Paths must be under SAMPLER_MCP_IMPORT_ROOTS.",
		inputSchema: {
			type: "object",
			properties: {
				asset: assetArg,
				textures: { type: "object", description: "usage -> image path (basecolor, normal, roughness, metallic, height, ...)" },
				position: { type: "integer", minimum: 0, description: "Insert above this index; defaults to the top." },
			},
			required: ["textures"],
		},
		run: ({ asset, textures, position }) => {
			const files = {};
			for (const [usage, file] of Object.entries(textures ?? {})) {
				const resolved = approvedPath(file, "import");
				if (!existsSync(resolved)) throw new Error(`Not found: ${resolved}`);
				files[usage] = forwardSlashes(resolved);
			}
			return call("import_textures", { asset: asset ?? null, files, position: position ?? null });
		},
	},
	{
		name: "remove_layer",
		annotations: REMOVE,
		description: "Delete one layer. Needs confirm=true and the expected layer_name.",
		inputSchema: {
			type: "object",
			properties: { ...layerArgs, confirm: { type: "boolean" } },
			required: ["layer_index", "layer_name", "confirm"],
		},
		run: (args) => {
			requireConfirm(args, "remove_layer");
			return call("remove_layer", layerParams(args));
		},
	},
	{
		name: "export_material",
		annotations: OVERWRITE,
		description:
			"Export an asset's maps and wait until the files are written. Folder must be under SAMPLER_MCP_EXPORT_ROOTS; existing files are kept unless overwrite=true.",
		inputSchema: {
			type: "object",
			properties: {
				asset: assetArg,
				folder: { type: "string" },
				name: { type: "string", description: "File name prefix; defaults to the asset name." },
				format: { type: "string", enum: ["png", "jpg", "tga", "tif", "exr", "sbsar"], default: "png" },
				resolution: { type: "integer", enum: [256, 512, 1024, 2048, 4096], default: 1024 },
				channels: { type: "array", items: { type: "string" }, description: "e.g. basecolor, normal, roughness, metallic. Default: all." },
				overwrite: { type: "boolean", default: false },
				timeout_seconds: { type: "integer", minimum: 5, maximum: 600, default: 120 },
			},
			required: ["folder"],
		},
		run: async ({ asset, folder, name, format = "png", resolution = 1024, channels = [], overwrite = false, timeout_seconds = 120 }) => {
			const dir = approvedPath(folder, "export");
			const startedAt = Date.now();
			const res = await callSampler("export_material", {
				asset: asset ?? null,
				dir: forwardSlashes(dir),
				name: name ?? null,
				format,
				resolution,
				channels,
				overwrite,
			});
			if (!res.ok) return unwrap(res);
			const files = await waitForExport(dir, startedAt, timeout_seconds * 1000);
			if (!files) return { ...text(`Export started but no finished files appeared in ${dir} within ${timeout_seconds}s.`), isError: true };
			return text({ folder: dir, files: files.map((f) => ({ file: path.basename(f), bytes: statSync(f).size })) });
		},
	},
	{
		name: "save_project",
		annotations: OVERWRITE,
		description: "Save the open project in place (needs confirm=true), or to a new .ssa path under SAMPLER_MCP_EXPORT_ROOTS.",
		inputSchema: {
			type: "object",
			properties: { path: { type: "string", description: "Optional new .ssa path" }, confirm: { type: "boolean" } },
		},
		run: (args) => {
			if (args.path) {
				const target = approvedPath(args.path, "export");
				if (!target.toLowerCase().endsWith(".ssa")) throw new Error("Project path must end with .ssa");
				if (existsSync(target)) requireConfirm(args, `Overwriting ${target}`);
				return call("save_project", { path: forwardSlashes(target) });
			}
			requireConfirm(args, "Saving over the current project");
			return call("save_project", {});
		},
	},
	{
		name: "get_viewport_settings",
		annotations: READ,
		description:
			"Read the 3D viewport settings of the selected asset (preview mesh, environment HDRI, light rotation/intensity, shadows, camera FOV, tiling, ...) and list the built-in meshes and environments. Uses Sampler internals (experimental).",
		inputSchema: { type: "object", properties: {} },
		run: () => call("get_viewport"),
	},
	{
		name: "set_viewport_settings",
		annotations: OVERWRITE,
		description:
			"Change the 3D viewport of the selected asset without opening any panel. Keys: mesh, environment (names from get_viewport_settings), environment_rotation (-180..180), environment_intensity (-4..4), environment_blur (0..1), environment_visible, shadows, ground_plane, ground_reflection, camera_fov (5..120), camera_perspective, point_of_view (1 = front), texture_rotation, tiling_u, tiling_v, show_grid, displacement_quality (0..1). The free orbit camera position is not reachable and is lost when point_of_view changes. Uses Sampler internals (experimental).",
		inputSchema: {
			type: "object",
			properties: { values: { type: "object", description: "key -> value" } },
			required: ["values"],
		},
		run: ({ values }) => call("set_viewport", { values }),
	},
	{
		name: "get_viewport_screenshot",
		annotations: READ,
		description: "PNG of the Sampler window (viewport, layers, properties) so you can check the result.",
		inputSchema: {
			type: "object",
			properties: { max_width: { type: "integer", minimum: 320, maximum: 3840, default: 1600 } },
		},
		run: async ({ max_width = 1600 } = {}) => {
			const res = await callSampler("screenshot", { max_width: Math.round(max_width) });
			if (!res.ok) return unwrap(res);
			return { content: [{ type: "image", data: res.result, mimeType: "image/png" }] };
		},
	},
	{
		name: "execute_sampler_code",
		annotations: ANYTHING,
		description:
			"Escape hatch: run arbitrary Python inside Sampler (substance_sampler preloaded, set `result` to return). Works only after the user clicks 'Allow raw Python' in the SamplerMCP panel. Prefer the typed tools.",
		inputSchema: {
			type: "object",
			properties: { code: { type: "string", description: "Python source" } },
			required: ["code"],
		},
		run: ({ code }) => call("execute", { code: String(code ?? "") }),
	},
];

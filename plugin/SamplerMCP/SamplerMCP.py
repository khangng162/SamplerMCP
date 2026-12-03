import base64
import contextlib
import hmac
import io
import json
import os
import queue
import secrets
import socket
import sys
import threading
import traceback

import shiboken6
from PySide6 import QtCore, QtGui, QtQml, QtQuick
import substance_sampler as s

HOST = "127.0.0.1"
PORT = int(os.environ.get("SAMPLER_MCP_PORT", "9877"))
TOKEN_FILE = os.path.join(os.path.expanduser("~"), ".sampler-mcp", "token-%d" % PORT)
TIMEOUT = 300
READ_TIMEOUT = 10
MAX_REQUEST = 1 << 20

# Survives plugin reloads so the previous listener is closed instead of stacking a second one on the port.
_shared = getattr(sys, "_sampler_mcp", None)
if _shared is None:
	_shared = {"server": None, "dispatcher": None, "jobs": queue.Queue(), "status": "Not started", "token": None}
	sys._sampler_mcp = _shared
_shared["allow_execute"] = False


def find_asset(name):
	assets = s.get_project_assets()
	if name is None:
		sel = s.get_selected_asset()
		if sel is None:
			raise ValueError("No asset selected; pass asset")
		return sel
	for a in assets:
		if a.name == name:
			return a
	raise ValueError("Asset %r not found. Assets: %s" % (name, [a.name for a in assets]))


def find_layer(asset, index, name=None):
	layers = asset.get_layers()
	if not 0 <= index < len(layers):
		raise ValueError("Layer index %d out of range 0..%d" % (index, len(layers) - 1))
	layer = layers[index]
	if name is not None and layer.name != name:
		raise ValueError("Layer %d is %r, not %r; the stack changed, re-run list_layers" % (index, layer.name, name))
	return layer


def plain(v):
	if isinstance(v, (list, tuple)):
		return [plain(x) for x in v]
	if v is None or isinstance(v, (bool, int, float, str)):
		return v
	return repr(v)


def describe_param(p):
	d = {"id": p.identifier, "label": p.label, "type": str(p.type).split(".")[-1], "value": plain(p.value)}
	for key in ("min_value", "max_value", "default_value"):
		try:
			d[key.replace("_value", "")] = plain(getattr(p, key))
		except Exception:
			pass
	for fn, key in ((p.enum_values, "enum"), (p.value_labels, "components")):
		try:
			got = fn()
			if got:
				d[key] = plain(got)
		except Exception:
			pass
	return d


def layer_names(asset):
	return [l.name for l in asset.get_layers()]


def top_position(asset, position):
	return position if position is not None else max(len(asset.get_layers()) - 1, 0)


def op_ping(P):
	return "pong"


def op_project_info(P):
	sel = s.get_selected_asset()
	return {
		"project_path": s.get_project_path(),
		"selected": sel.name if sel else None,
		"assets": [
			{"name": a.name, "resolution": list(a.document_resolution), "layers": layer_names(a)}
			for a in s.get_project_assets()
		],
	}


def op_list_layers(P):
	return [
		{"index": i, "name": l.name, "type": str(l.type).split(".")[-1], "channels": [u.id for u in l.applied_channels]}
		for i, l in enumerate(find_asset(P.get("asset")).get_layers())
	]


def op_get_layer_parameters(P):
	layer = find_layer(find_asset(P.get("asset")), P["index"], P.get("name"))
	return [describe_param(p) for p in layer.parameters if not p.identifier.startswith("$") and p.visible]


def op_set_layer_parameters(P):
	layer = find_layer(find_asset(P.get("asset")), P["index"], P.get("name"))
	params = {p.identifier: p for p in layer.parameters}
	for key, value in P["values"].items():
		if key not in params:
			raise ValueError("Unknown parameter %r. Known: %s" % (key, sorted(k for k in params if not k.startswith("$"))))
		p = params[key]
		if str(p.type).endswith("image") or str(p.type).endswith("string"):
			raise ValueError("%r is a %s parameter; not settable here" % (key, p.type))
		flat = value if isinstance(value, list) else [value]
		lo, hi = p.min_value, p.max_value
		los = lo if isinstance(lo, (list, tuple)) else [lo] * len(flat)
		his = hi if isinstance(hi, (list, tuple)) else [hi] * len(flat)
		for v, a, b in zip(flat, los, his):
			if isinstance(v, (int, float)) and not isinstance(v, bool) and a is not None and b is not None and a < b and not (a <= v <= b):
				raise ValueError("%r value %r outside %r..%r" % (key, v, a, b))
	changed = {}
	for key, value in P["values"].items():
		p = params[key]
		before = plain(p.value)
		p.value = value
		changed[key] = {"before": before, "after": plain(p.value)}
	return changed


def op_list_filters(P):
	return sorted(f.name for f in s.get_filters())


def op_add_filter(P):
	a = find_asset(P.get("asset"))
	match = [f for f in s.get_filters() if f.name == P["filter"]]
	if not match:
		raise ValueError("Unknown filter %r; see list_filters" % P["filter"])
	position = P.get("position")
	a.insert_filter(match[0], position if position is not None else len(a.get_layers()))
	return layer_names(a)


def op_search_library(P):
	query = P.get("query", "")
	source = {
		"material": s.get_materials,
		"generator": s.get_texture_generators,
		"filter": lambda q: [f for f in s.get_filters() if q.lower() in f.name.lower()],
	}[P.get("kind", "material")]
	counts = {}
	items = []
	for r in source(query):
		items.append({"name": r.name, "occurrence": counts.get(r.name, 0)})
		counts[r.name] = counts.get(r.name, 0) + 1
	return {"count": len(items), "items": items}


def op_add_library_material(P):
	a = find_asset(P.get("asset"))
	occurrence = P.get("occurrence", 0)
	matches = [r for r in s.get_materials(P["material"]) if r.name == P["material"]]
	if len(matches) <= occurrence:
		raise ValueError("%r occurrence %d not found (%d matches); see search_library" % (P["material"], occurrence, len(matches)))
	has_layers = bool(a.get_layers())
	a.insert_material(matches[occurrence], top_position(a, P.get("position")), s.BlendMode.blend_opacity, insert_above=has_layers)
	return layer_names(a)


def op_import_textures(P):
	a = find_asset(P.get("asset"))
	a.import_textures(P["files"], top_position(a, P.get("position")), insert_above=True)
	return layer_names(a)


def op_remove_layer(P):
	a = find_asset(P.get("asset"))
	target = find_layer(a, P["index"], P["name"])
	before = layer_names(a)
	# get_layers() lists bottom-to-top but remove_layer() counts from the top of the stack.
	a.remove_layer(len(before) - 1 - P["index"])
	after = layer_names(a)
	if after != before[: P["index"]] + before[P["index"] + 1 :]:
		raise RuntimeError("Sampler removed a different layer than %r (before %s, after %s). Press Ctrl+Z in Sampler." % (target.name, before, after))
	return after


def op_export_material(P):
	a = find_asset(P.get("asset"))
	folder = P["dir"]
	prefix = P.get("name") or a.name
	if not P.get("overwrite") and os.path.isdir(folder) and any(f.startswith(prefix + "_") for f in os.listdir(folder)):
		raise FileExistsError("Files starting with %r already exist in %s; pass overwrite=true" % (prefix, folder))
	os.makedirs(folder, exist_ok=True)
	a.export_material(
		folder,
		name=prefix,
		format=getattr(s.MaterialExportFormat, P.get("format", "png")),
		w_resolution=P.get("resolution", 1024),
		h_resolution=P.get("resolution", 1024),
		channels=P.get("channels", []),
		overwrite=bool(P.get("overwrite")),
	)
	return prefix


def op_save_project(P):
	saved = s.save_project_as(P["path"]) if P.get("path") else s.save_project()
	return {"saved": saved, "path": s.get_project_path()}


# Undocumented: the viewport keeps per-asset settings on a RendererParameters object inside the
# Viewport3D item. Located by class name and cached on sys; may break with a Sampler update.
VIEWPORT_SPEC = {
	"mesh": ("meshPath", "meshes", None),
	"environment": ("environmentMapPath", "hdri", None),
	"environment_rotation": ("environmentRotation", float, (-180, 180)),
	"environment_intensity": ("environmentLogExposure", float, (-4, 4)),
	"environment_blur": ("environmentBlur", float, (0, 1)),
	"environment_visible": ("environmentVisible", bool, None),
	"shadows": ("shadowsEnabled", bool, None),
	"ground_plane": ("showGroundplane", bool, None),
	"ground_reflection": ("groundplaneReflection", bool, None),
	"camera_fov": ("cameraFov", int, (5, 120)),
	"camera_perspective": ("cameraPerspectiveEnabled", bool, None),
	"point_of_view": ("pointOfView", int, (0, 10)),
	"texture_rotation": ("textureRotation", float, (-360, 360)),
	"tiling_u": ("defaultUTiling", float, (0.1, 50)),
	"tiling_v": ("defaultVTiling", float, (0.1, 50)),
	"show_grid": ("showGrid", bool, None),
	"displacement_quality": ("renderer:materialDisplacementQuality", float, (0, 1)),
}
ASSET_EXT = {"meshes": ".usdc", "hdri": ".exr"}


def builtin(folder):
	return sorted(n.rsplit(".", 1)[0] for n in QtCore.QDir(":/" + folder).entryList() if "." in n)


def find_viewport():
	cached = getattr(sys, "_sampler_mcp_viewport", None)
	if cached is not None and shiboken6.isValid(cached):
		return cached, cached.property("contextSettings")
	seen = set()
	# Keep the window wrappers referenced: once they are collected, PySide reports their items as deleted.
	windows = [w for w in QtGui.QGuiApplication.topLevelWindows() if hasattr(w, "contentItem")]
	stack = [w.contentItem() for w in windows]
	while stack:
		o = stack.pop()
		# Transient UI items can be destroyed while we walk; skip them.
		try:
			if not shiboken6.isValid(o):
				continue
			key = shiboken6.getCppPointer(o)[0]
			if key in seen:
				continue
			seen.add(key)
			if o.metaObject().className().startswith("Alg::Renderers::Impl::RendererParameters"):
				sys._sampler_mcp_viewport = o
				return o, o.property("contextSettings")
			kids = list(o.children()) + (list(o.childItems()) if isinstance(o, QtQuick.QQuickItem) else [])
		except RuntimeError:
			continue
		stack.extend(c for c in kids if isinstance(c, QtCore.QObject))
	raise RuntimeError("Viewport renderer settings not found; this Sampler version may have changed its internals")


def viewport_target(renderer, settings, prop):
	return (renderer, prop[9:]) if prop.startswith("renderer:") else (settings, prop)


def read_viewport():
	renderer, settings = find_viewport()
	out = {}
	for name, (prop, kind, _) in VIEWPORT_SPEC.items():
		target, prop = viewport_target(renderer, settings, prop)
		value = target.property(prop)
		if kind in ASSET_EXT and value.startswith("qrc:/"):
			value = value.rsplit("/", 1)[-1].rsplit(".", 1)[0]
		out[name] = value
	return out


def op_get_viewport(P):
	return {"settings": read_viewport(), "meshes": builtin("meshes"), "environments": builtin("hdri")}


def op_set_viewport(P):
	renderer, settings = find_viewport()
	before = read_viewport()
	writes = []
	for name, value in P["values"].items():
		if name not in VIEWPORT_SPEC:
			raise ValueError("Unknown viewport setting %r. Known: %s" % (name, sorted(VIEWPORT_SPEC)))
		prop, kind, bounds = VIEWPORT_SPEC[name]
		if kind in ASSET_EXT:
			if value not in builtin(kind):
				raise ValueError("Unknown %s %r. Available: %s" % (name, value, builtin(kind)))
			value = "qrc:/%s/%s%s" % (kind, value, ASSET_EXT[kind])
		elif kind is bool:
			if not isinstance(value, bool):
				raise ValueError("%s must be true or false" % name)
		else:
			if isinstance(value, bool) or not isinstance(value, (int, float)):
				raise ValueError("%s must be a number" % name)
			if bounds and not (bounds[0] <= value <= bounds[1]):
				raise ValueError("%s=%r outside %r..%r" % (name, value, bounds[0], bounds[1]))
			value = kind(value)
		writes.append(viewport_target(renderer, settings, prop) + (value,))
	for target, prop, value in writes:
		target.setProperty(prop, value)
	after = read_viewport()
	return {k: {"before": before[k], "after": after[k]} for k in P["values"]}


def op_screenshot(P):
	window = [w for w in QtGui.QGuiApplication.topLevelWindows() if w.isVisible() and hasattr(w, "grabWindow")][0]
	image = window.grabWindow()
	if image.width() > P.get("max_width", 1600):
		image = image.scaledToWidth(P["max_width"], QtCore.Qt.SmoothTransformation)
	buffer = QtCore.QBuffer()
	buffer.open(QtCore.QIODevice.WriteOnly)
	image.save(buffer, "PNG")
	return base64.b64encode(bytes(buffer.data())).decode("ascii")


def op_execute(P):
	if not _shared["allow_execute"]:
		raise PermissionError("Raw Python is off. Click 'Allow raw Python' in the SamplerMCP panel to turn it on until Sampler restarts.")
	scope = {"substance_sampler": s, "__name__": "__sampler_mcp__"}
	exec(P["code"], scope)
	return scope.get("result")


OPS = {name[3:]: fn for name, fn in list(globals().items()) if name.startswith("op_")}


def _run(op, params):
	fn = OPS.get(op)
	if fn is None:
		return {"ok": False, "error": "Unknown op %r; update the plugin and the server together" % op}
	out = io.StringIO()
	try:
		with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
			result = fn(params)
		try:
			json.dumps(result)
		except TypeError:
			result = plain(result)
		return {"ok": True, "result": result, "stdout": out.getvalue()}
	except Exception as e:
		error = traceback.format_exc() if op == "execute" else "%s: %s" % (type(e).__name__, e)
		return {"ok": False, "error": error, "stdout": out.getvalue()}


def _drain_jobs():
	while True:
		try:
			op, params, box, done = _shared["jobs"].get_nowait()
		except queue.Empty:
			return
		box["value"] = _run(op, params)
		done.set()


class Dispatcher(QtCore.QObject):
	wake = QtCore.Signal()

	def __init__(self):
		super().__init__()
		# Queued so the slot always runs on the GUI thread, never on the socket thread.
		self.wake.connect(self.drain, QtCore.Qt.QueuedConnection)

	@QtCore.Slot()
	def drain(self):
		_drain_jobs()


def _submit(op, params):
	box = {}
	done = threading.Event()
	_shared["jobs"].put((op, params, box, done))
	_shared["dispatcher"].wake.emit()
	if not done.wait(TIMEOUT):
		return {"ok": False, "error": "Timed out waiting for the Sampler main thread"}
	return box["value"]


def _read_request(conn):
	conn.settimeout(READ_TIMEOUT)
	data = b""
	while not data.endswith(b"\n"):
		chunk = conn.recv(65536)
		if not chunk:
			break
		data += chunk
		# Requests are one JSON object per line; anything else (e.g. a browser's HTTP request) is dropped.
		if data[:1] != b"{":
			raise ValueError("not a SamplerMCP request")
		if len(data) > MAX_REQUEST:
			raise ValueError("request too large")
	request = json.loads(data.decode("utf-8"))
	if not isinstance(request, dict):
		raise ValueError("not a SamplerMCP request")
	return request


def _handle(conn):
	with conn:
		try:
			request = _read_request(conn)
		except Exception:
			return
		token = str(request.get("token", "")).encode("utf-8")
		if not hmac.compare_digest(token, _shared["token"].encode("ascii")):
			response = {"ok": False, "error": "Token rejected; another Sampler may own this port"}
		else:
			params = request.get("params")
			response = _submit(str(request.get("op", "")), params if isinstance(params, dict) else {})
		_shared["status"] = "Last request: " + ("ok" if response.get("ok") else "error")
		try:
			conn.sendall((json.dumps(response) + "\n").encode("utf-8"))
		except OSError:
			pass


def _serve(server):
	while True:
		try:
			conn, _ = server.accept()
		except OSError:
			return
		threading.Thread(target=_handle, args=(conn,), daemon=True).start()


def _write_token():
	os.makedirs(os.path.dirname(TOKEN_FILE), exist_ok=True)
	token = secrets.token_hex(32)
	# Overwritten on every start, so the file stays one short line.
	fd = os.open(TOKEN_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
	with os.fdopen(fd, "w") as f:
		f.write(token)
	return token


def _start_server():
	old = _shared.get("server")
	if old is not None:
		try:
			old.close()
		except OSError:
			pass
		_shared["server"] = None
	server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
	if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
		server.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
	try:
		server.bind((HOST, PORT))
	except OSError as e:
		server.close()
		_shared["status"] = "Port %d busy: %s" % (PORT, e)
		print("SamplerMCP: " + _shared["status"])
		return
	# Only the instance that owns the port writes the token, so a second Sampler cannot clobber it.
	_shared["token"] = _write_token()
	server.listen(16)
	_shared["server"] = server
	_shared["status"] = "Listening on %s:%d" % (HOST, PORT)
	print("SamplerMCP: " + _shared["status"])
	threading.Thread(target=_serve, args=(server,), daemon=True).start()


def _setup_dispatcher():
	dispatcher = Dispatcher()
	dispatcher.moveToThread(QtCore.QCoreApplication.instance().thread())
	_shared["dispatcher"] = dispatcher


class SamplerMCP(QtQuick.QQuickItem):
	@QtCore.Slot(result=str)
	def status(self):
		return _shared["status"]

	@QtCore.Slot(result=bool)
	def allowExecute(self):
		return _shared["allow_execute"]

	@QtCore.Slot(result=bool)
	def toggleExecute(self):
		_shared["allow_execute"] = not _shared["allow_execute"]
		return _shared["allow_execute"]


def _register_qml():
	QtQml.qmlRegisterType(SamplerMCP, "SamplerMCP", 1, 0, "SamplerMCP")


_setup_dispatcher()
_start_server()
s.run_in_main_thread(_register_qml)

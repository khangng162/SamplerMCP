import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";

const out = "dist/SamplerMCP-plugin.zip";
mkdirSync("dist", { recursive: true });
rmSync(out, { force: true });
// tar ships with Windows 10+, macOS and Linux runners and writes zip with -a / --format.
execFileSync("tar", ["-a", "-c", "-f", out, "-C", "plugin", "SamplerMCP"], { stdio: "inherit" });
console.log("Wrote " + out);

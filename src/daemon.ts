// Starts, finds and stops the background proxy of a project.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { readPort } from "./config.ts";
import type { Health } from "./proxy.ts";
import { VERSION } from "./version.ts";

export const ENTRY = join(import.meta.dir, "..", "index.ts");
// Bun would otherwise load .env and bunfig.toml from the project it runs in. They could turn off certificate checks,
// reroute requests, or run the project's own code inside the filter.
export const RUN_ARGS = ["--no-env-file", `--config=${join(import.meta.dir, "..", "bunfig.toml")}`, ENTRY];

/** The running proxy's state, null if nothing listens, or "foreign" if something else uses the port. */
export async function getHealth(port: number, session?: string): Promise<Health | "foreign" | null> {
  let response: Response;
  try {
    response = await fetch(
      `http://127.0.0.1:${port}/__filter/health${session === undefined ? "" : `?session=${encodeURIComponent(session)}`}`,
      { signal: AbortSignal.timeout(3000) },
    );
  } catch (error) {
    return (error as Error).name === "TimeoutError" ? "foreign" : null;
  }
  try {
    const health = (await response.json()) as Health;
    return health.app === "claude-filter" ? health : "foreign";
  } catch {
    return "foreign";
  }
}

/** Stops the proxy on this port if it belongs to this project. */
export async function stopProxy(port: number, root: string): Promise<boolean> {
  const health = await getHealth(port);
  if (!health || health === "foreign" || health.root !== root) return false;
  await fetch(`http://127.0.0.1:${port}/__filter/shutdown`, { method: "POST", headers: { "x-claude-filter": "1" } });
  for (let i = 0; i < 50 && (await getHealth(port)); i++) await Bun.sleep(100);
  return true;
}

/** Makes sure this project's proxy is running with the current code and a valid config. */
export async function ensureProxy(root: string): Promise<{ port: number }> {
  const port = readPort(root);
  let health = await getHealth(port);
  if (health && health !== "foreign" && health.root === root && health.version !== VERSION) {
    await stopProxy(port, root);
    health = null;
  }
  if (!health) {
    spawn(process.execPath, [...RUN_ARGS, "serve", root], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      cwd: root,
    }).unref();
    for (let i = 0; i < 100 && !health; i++) {
      await Bun.sleep(100);
      health = await getHealth(port);
    }
  }
  if (!health) throw new Error("the proxy did not start");
  if (health === "foreign" || health.root !== root) {
    throw new Error(`port ${port} is used by something else. Change "port" in claude-filter.toml and run init again`);
  }
  if (health.configError) throw new Error(health.configError);
  return { port };
}

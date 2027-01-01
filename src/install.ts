// Adds claude-filter to a project, or removes it.
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CONFIG_FILE, readPort } from "./config.ts";
import { RUN_ARGS } from "./daemon.ts";
import { TEMPLATE } from "./template.ts";

interface Hook {
  type: string;
  url?: string;
  args?: string[];
  [key: string]: unknown;
}
interface HookGroup {
  matcher?: string;
  hooks: Hook[];
}
interface Settings {
  env?: Record<string, string>;
  hooks?: Record<string, HookGroup[]>;
  [key: string]: unknown;
}

const ENV = { DISABLE_ERROR_REPORTING: "1", DISABLE_FEEDBACK_COMMAND: "1" };
export const baseUrl = (port: number) => `http://127.0.0.1:${port}`;

/** Claude Code keeps local settings at the repository root, so the filter has to live there too. */
export function findRoot(dir: string): string {
  const start = realpathSync(resolve(dir));
  for (let d = start; ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return d;
    if (dirname(d) === d) return start;
  }
}

const settingsPath = (root: string) => join(root, ".claude", "settings.local.json");

function readSettings(root: string): Settings {
  const path = settingsPath(root);
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Settings;
  } catch {
    throw new Error(`${path} isn't valid JSON. Fix it first; nothing was changed`);
  }
}

function writeSettings(root: string, settings: Settings) {
  mkdirSync(join(root, ".claude"), { recursive: true });
  writeFileSync(settingsPath(root), JSON.stringify(settings, null, 2) + "\n");
}

const isOurs = (hook: Hook) => hook.url?.includes("/__filter/") || hook.args?.includes("filter-hook");

function withoutOurs(settings: Settings): Settings {
  const hooks: Record<string, HookGroup[]> = {};
  for (const [event, groups] of Object.entries(settings.hooks ?? {})) {
    const kept = groups.map((g) => ({ ...g, hooks: g.hooks.filter((h) => !isOurs(h)) })).filter((g) => g.hooks.length);
    if (kept.length) hooks[event] = kept;
  }
  const env = { ...settings.env };
  if (env.ANTHROPIC_BASE_URL?.startsWith("http://127.0.0.1:")) {
    for (const key of ["ANTHROPIC_BASE_URL", ...Object.keys(ENV)]) delete env[key];
  }
  const { hooks: _h, env: _e, ...rest } = settings;
  return { ...rest, ...(Object.keys(env).length && { env }), ...(Object.keys(hooks).length && { hooks }) };
}

function freePort(): number {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const { port } = server;
  server.stop(true);
  return port!;
}

const settingsPort = (settings: Settings) =>
  Number(/^http:\/\/127\.0\.0\.1:(\d+)$/.exec(settings.env?.ANTHROPIC_BASE_URL ?? "")?.[1]) || null;

/** The project's settings with the current version of our hooks and variables. */
function withOurs(existing: Settings, root: string, port: number): Settings {
  const settings = withoutOurs(existing);
  if (settings.env?.ANTHROPIC_BASE_URL) {
    throw new Error(
      `this project already sets ANTHROPIC_BASE_URL. Put that address in "upstream" in ${CONFIG_FILE}, remove it from .claude/settings.local.json, and run init again`,
    );
  }
  const command: Hook = {
    type: "command",
    command: process.execPath,
    args: [...RUN_ARGS, "filter-hook", root],
    timeout: 30,
    onFailure: "block",
  };
  const http: Hook = { type: "http", url: `${baseUrl(port)}/__filter/hook`, timeout: 30 };
  const add = (event: string, group: HookGroup) => {
    settings.hooks ??= {};
    (settings.hooks[event] ??= []).push(group);
  };
  add("SessionStart", { hooks: [command] });
  add("UserPromptSubmit", { hooks: [command] });
  add("PreToolUse", { matcher: "Bash|PowerShell|Write|Edit|NotebookEdit|mcp__.*", hooks: [http] });
  add("PostToolUse", { matcher: "*", hooks: [http] });
  settings.env = { ...settings.env, ANTHROPIC_BASE_URL: baseUrl(port), ...ENV };
  return settings;
}

/** Only our entries, in a form that ignores their order and everything the user added. */
function ours(settings: Settings): string {
  const hooks = Object.entries(settings.hooks ?? {}).flatMap(([event, groups]) =>
    groups.flatMap((g) =>
      g.hooks.filter(isOurs).map((h) => JSON.stringify([event, g.matcher, Object.entries(h).sort()])),
    ),
  );
  const env = ["ANTHROPIC_BASE_URL", ...Object.keys(ENV)].map((key) => `${key}=${settings.env?.[key]}`);
  return [...hooks.sort(), ...env].join("\n");
}

export function installWarnings(root: string, port: number): string[] {
  try {
    const settings = readSettings(root);
    if (ours(settings) === ours(withOurs(settings, root, port))) return [];
  } catch {
    // Unreadable or conflicting settings need attention too.
  }
  return ['the hooks in .claude/settings.local.json are out of date. Run "claude-filter update"'];
}

function updateGitignore(root: string) {
  if (!existsSync(join(root, ".git"))) return;
  const path = join(root, ".gitignore");
  const current = existsSync(path) ? readFileSync(path, "utf8") : "";
  const lines = current.split(/\r?\n/).map((l) => l.trim().replace(/^\//, ""));
  const missing = [CONFIG_FILE, ".claude/settings.local.json"].filter((f) => !lines.includes(f));
  if (!missing.length) return;
  appendFileSync(
    path,
    `${current && !current.endsWith("\n") ? "\n" : ""}\n# claude-filter (holds sensitive terms)\n${missing.join("\n")}\n`,
  );
}

export function install(dir: string): { root: string; created: boolean } {
  const root = findRoot(dir);
  const configPath = join(root, CONFIG_FILE);
  const settings = readSettings(root);
  const created = !existsSync(configPath);
  const port = created ? freePort() : readPort(root);
  const updated = withOurs(settings, root, port);
  if (created) writeFileSync(configPath, TEMPLATE.replace("__PORT__", String(port)));
  writeSettings(root, updated);
  updateGitignore(root);
  return { root, created };
}

/** Refreshes the hooks of an installed project. Never touches its config, even when that is invalid. */
export function update(dir: string): { root: string; changed: boolean; oldPort: number | null; port: number } {
  const root = findRoot(dir);
  const settings = readSettings(root);
  const installed = Object.values(settings.hooks ?? {}).some((groups) => groups.some((g) => g.hooks.some(isOurs)));
  if (!installed) throw new Error(`${root} doesn't use claude-filter yet. Run "claude-filter init" there`);
  const oldPort = settingsPort(settings);
  let port: number;
  try {
    port = readPort(root);
  } catch (error) {
    if (!oldPort) throw error;
    port = oldPort;
  }
  const updated = withOurs(settings, root, port);
  const changed = ours(settings) !== ours(updated);
  if (changed) writeSettings(root, updated);
  updateGitignore(root);
  return { root, changed, oldPort, port };
}

export function uninstall(dir: string): string {
  const root = findRoot(dir);
  writeSettings(root, withoutOurs(readSettings(root)));
  return root;
}

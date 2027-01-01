import { afterAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ENTRY, stopProxy } from "../../src/daemon.ts";
import { ConfigSource } from "../../src/config.ts";
import { project } from "../helpers.ts";

const PORT = 20000 + (process.pid % 20000);
const root = project(`port = ${PORT}\nterms = ["qx"]\n`);
const settingsPath = join(root, ".claude", "settings.local.json");
const configPath = join(root, "claude-filter.toml");
const settings = () => JSON.parse(readFileSync(settingsPath, "utf8"));

function cli(args: string[], input?: object, env: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, [ENTRY, ...args], {
    cwd: root,
    encoding: "utf8",
    input: input && JSON.stringify(input),
    env: { ...process.env, FORCE_COLOR: "", ...env },
  });
  return { code: result.status, out: result.stdout + result.stderr };
}
const prompt = (session_id: string) =>
  cli(
    ["filter-hook", root],
    { hook_event_name: "UserPromptSubmit", session_id },
    { ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORT}` },
  ).out;

afterAll(() => stopProxy(PORT, root));

test("update refuses projects that never had the filter", () => {
  const { code, out } = cli(["update"]);
  expect(code).toBe(1);
  expect(out).toContain("claude-filter init");
});

test("update refreshes old hooks and keeps the user's own settings and config", () => {
  expect(cli(["init"]).code).toBe(0);
  const current = settings();
  const old = settings();
  delete old.env.DISABLE_ERROR_REPORTING;
  old.hooks.UserPromptSubmit[0].hooks[0].args[0] = "C:/old/place/index.ts";
  delete old.hooks.PreToolUse;
  old.hooks.Stop = [{ hooks: [{ type: "command", command: "mine" }] }];
  old.permissions = { allow: ["Bash(ls)"] };
  writeFileSync(settingsPath, JSON.stringify(old));
  const config = readFileSync(configPath, "utf8");

  expect(cli(["check"]).out).toContain("out of date");
  expect(cli(["update"]).out).toContain("hooks updated");
  expect(settings()).toEqual({
    ...current,
    permissions: old.permissions,
    hooks: { ...current.hooks, Stop: old.hooks.Stop },
  });
  expect(readFileSync(configPath, "utf8")).toBe(config);
  expect(cli(["update"]).out).toContain("already up to date");
  expect(cli(["check"]).out).not.toContain("out of date");
});

test("colours appear only when wanted, and never in hook output", () => {
  expect(cli(["check"]).out).not.toContain("\x1b[");
  expect(cli(["check"], undefined, { FORCE_COLOR: "1" }).out).toContain("\x1b[33mWarnings (1):\x1b[0m");
  const env = { FORCE_COLOR: "1", ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORT}` };
  expect(
    cli(["filter-hook", root], { hook_event_name: "UserPromptSubmit", session_id: "colours" }, env).out,
  ).not.toContain("\x1b[");
});

test("a word list that git would commit causes a warning", () => {
  const repo = project(`term_files = ["list.txt", "ignored.txt"]`, {
    "list.txt": "Acme",
    "ignored.txt": "Nimbus",
    ".gitignore": "ignored.txt",
  });
  const { warnings } = new ConfigSource(repo).load();
  expect(warnings).toEqual([]);
  // GIT_* variables are set inside git hooks and would point git at the wrong repository.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  spawnSync("git", ["init", "-q", repo], { env });
  expect(new ConfigSource(repo).load().warnings).toEqual([
    "list.txt: git doesn't ignore this word list. Add it to .gitignore",
  ]);
});

test("a session sees its warnings once, and again when they change", () => {
  expect(prompt("s1")).toContain("with 1 warning:");
  expect(prompt("s1")).toBe("");
  expect(prompt("s2")).toContain("only 2 characters");
  writeFileSync(configPath, `port = ${PORT}\nterms = ["qx", "QX"]\n`);
  expect(prompt("s1")).toContain("with 3 warnings:");
});

test("an invalid config blocks prompts, fails check, and is left alone by update", () => {
  const invalid = `port = ${PORT}\nold_option = 1\nterms = [1]\n`;
  writeFileSync(configPath, invalid);
  const blocked = JSON.parse(prompt("s1"));
  expect(blocked.decision).toBe("block");
  expect(blocked.reason).toContain("old_option");
  expect(blocked.reason).toContain("terms must be a list");
  for (const command of ["check", "update"]) {
    const { code, out } = cli([command]);
    expect(code).toBe(1);
    expect(out).toContain("Errors (2)");
  }
  expect(readFileSync(configPath, "utf8")).toBe(invalid);
  writeFileSync(configPath, `port = ${PORT}\nterms = ["Acme"]\n`);
  expect(prompt("s1")).toBe("");
});

#!/usr/bin/env bun
import { dim, green, red, yellow } from "./src/colors.ts";
import { CONFIG_FILE, ConfigError, ConfigSource, readPort } from "./src/config.ts";
import { ensureProxy, getHealth, stopProxy } from "./src/daemon.ts";
import { baseUrl, findRoot, install, installWarnings, uninstall, update } from "./src/install.ts";
import { startProxy } from "./src/proxy.ts";

const HELP = `claude-filter: hides sensitive text from Claude Code

  init [dir]             add the filter to a project
  update [dir ...]       refresh the hooks of projects that already use it (keeps ${CONFIG_FILE})
  check [dir]            list errors and warnings, and show what the config hides
  test <text>            show what Claude would see (run inside the project)
  test --file <path>     the same, for a file
  status [dir]           show whether the proxy runs and what it has hidden
  stop [dir]             stop the proxy
  uninstall [dir]        remove the filter from a project (keeps ${CONFIG_FILE})`;

const CONTEXT =
  "claude-filter is active: sensitive text in this project is replaced with [REDACTED] or [REDACTED:LABEL] before you see it. " +
  "The real values still exist on disk and in databases, so a placeholder is not a bug. Don't try to recover hidden values, and never " +
  "put a placeholder in a file, command or query. Change files that contain hidden values with Edit on the surrounding lines, not by rewriting them.";

/** Runs on SessionStart and UserPromptSubmit. A prompt is blocked unless requests really go through the proxy. */
async function runHook(root: string) {
  const input = (await Bun.stdin.json()) as { hook_event_name: string; session_id?: string };
  const isPrompt = input.hook_event_name === "UserPromptSubmit";
  try {
    const { port } = await ensureProxy(root);
    if (process.env.ANTHROPIC_BASE_URL !== baseUrl(port)) {
      throw new Error(
        "this session doesn't go through the proxy. Run init again and restart Claude Code; also check for another ANTHROPIC_BASE_URL setting",
      );
    }
    if (!isPrompt) {
      console.log(
        JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: CONTEXT } }),
      );
      return;
    }
    // Warnings come with a prompt because VS Code doesn't show messages from SessionStart hooks.
    const health = await getHealth(port, input.session_id ?? "");
    if (health && health !== "foreign" && health.warnings.length)
      console.log(JSON.stringify({ systemMessage: warningNotice(health.warnings) }));
  } catch (error) {
    const reason = `claude-filter: ${(error as Error).message}`;
    console.log(
      JSON.stringify(
        isPrompt
          ? { decision: "block", reason }
          : { systemMessage: `${reason}\nPrompts are blocked until this is fixed.` },
      ),
    );
  }
}

function warningNotice(warnings: string[]): string {
  const shown = warnings.slice(0, 3).map((w) => `- ${w}`);
  if (warnings.length > 3) shown.push(`- and ${warnings.length - 3} more`);
  return `claude-filter is on, with ${warnings.length} warning${warnings.length === 1 ? "" : "s"}:\n${shown.join("\n")}\nRun "claude-filter check" for details.`;
}

/** Prints errors and warnings. Returns false when there are errors. */
function check(root: string): boolean {
  const print = (title: string, items: string[], color: typeof red) =>
    items.length &&
    console.log(`${color(`${title} (${items.length}):`)}\n${items.map((i) => `  ${color("-")} ${i}`).join("\n")}\n`);
  try {
    const { summary, warnings, port } = new ConfigSource(root).load();
    const list = (items: string[]) => items.join(", ") || "none";
    print("Warnings", [...warnings, ...installWarnings(root, port)], yellow);
    console.log(
      [
        green("Config is valid."),
        `${dim("Terms and rules:")} ${summary.rules}`,
        ...summary.lists.map(({ file, terms }) => `${dim("Word list:")} ${file} (${terms} terms)`),
        `${dim("Hidden .env values:")} ${list(summary.secrets)}`,
        `${dim("Not hidden (too short or harmless):")} ${list(summary.skippedSecrets)}`,
        `${dim("Missing env files:")} ${list(summary.missingEnvFiles)}`,
      ].join("\n"),
    );
    return true;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    print("Errors", error.errors, red);
    console.log(red(`${CONFIG_FILE} is invalid. Prompts are blocked until this is fixed.`));
    return false;
  }
}

async function main([command, ...args]: string[]) {
  switch (command) {
    case "init": {
      const { root, created } = install(args[0] ?? ".");
      console.log(
        `Added to ${root}\n${created ? "Created" : "Kept"} ${CONFIG_FILE}${created ? ": add your terms there" : ""}\nRestart Claude Code in this project to activate the filter.`,
      );
      return;
    }
    case "uninstall":
      console.log(`Removed from ${uninstall(args[0] ?? ".")}. Restart Claude Code in this project.`);
      return;
    case "update":
      for (const dir of args.length ? args : ["."]) {
        try {
          const { root, changed, oldPort, port } = update(dir);
          // A proxy on a port that is no longer used would otherwise linger for hours.
          if (oldPort && oldPort !== port) await stopProxy(oldPort, root);
          console.log(
            `${root}: ${changed ? green("hooks updated. Restart Claude Code there") : "hooks already up to date"}`,
          );
          if (!check(root)) process.exitCode = 1;
        } catch (error) {
          console.error(red(`claude-filter: ${(error as Error).message}`, process.stderr));
          process.exitCode = 1;
        }
      }
      return;
    case "check":
      if (!check(findRoot(args[0] ?? "."))) process.exitCode = 1;
      return;
    case "test": {
      const text = args[0] === "--file" ? await Bun.file(args[1] ?? "").text() : args.join(" ");
      console.log(new ConfigSource(findRoot(".")).load().matcher.redact(text));
      return;
    }
    case "status": {
      const port = readPort(findRoot(args[0] ?? "."));
      const health = await getHealth(port);
      console.log(
        health === null
          ? "Not running (it starts with the next Claude Code session)"
          : health === "foreign"
            ? `Port ${port} is used by another program`
            : JSON.stringify(health, null, 2),
      );
      return;
    }
    case "stop": {
      const root = findRoot(args[0] ?? ".");
      console.log((await stopProxy(readPort(root), root)) ? "Stopped" : "Not running");
      return;
    }
    case "serve": {
      const exit = () => process.exit(0);
      startProxy(args[0]!, { onIdle: exit, onShutdown: exit });
      return;
    }
    case "filter-hook":
      return runHook(args[0]!);
    default:
      console.log(HELP);
      if (command && command !== "help" && command !== "--help") process.exitCode = 1;
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(red(`claude-filter: ${(error as Error).message}`, process.stderr));
  process.exit(1);
}

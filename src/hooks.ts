// Decisions for the PreToolUse and PostToolUse hooks, which Claude Code sends to the proxy over HTTP.
import { existsSync, readFileSync } from "node:fs";
import { redactDeep } from "./body.ts";
import type { Config } from "./config.ts";
import { PLACEHOLDER_PATTERN } from "./matcher.ts";

interface HookInput {
  hook_event_name?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  tool_response?: unknown;
}

const count = (value: unknown) => (JSON.stringify(value ?? "").match(PLACEHOLDER_PATTERN) ?? []).length;

export function handleToolHook(input: HookInput, config: Config): object {
  if (input.hook_event_name === "PostToolUse") {
    const updated = redactDeep(input.tool_response, config);
    if (JSON.stringify(updated) === JSON.stringify(input.tool_response)) return {};
    return { hookSpecificOutput: { hookEventName: "PostToolUse", updatedToolOutput: updated } };
  }
  if (input.hook_event_name === "PreToolUse" && usesPlaceholder(input.tool_name ?? "", input.tool_input ?? {})) {
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason:
          "claude-filter: this call contains a [REDACTED] placeholder. Placeholders stand for real values that are hidden from you, " +
          "so writing one would corrupt data and searching for one finds nothing. To change a file that contains hidden values, " +
          "use Edit on the surrounding lines only. To query data, filter on another column such as an ID.",
      },
    };
  }
  return {};
}

/** True when the call would introduce placeholders. Files that already contain them stay editable. */
function usesPlaceholder(tool: string, input: Record<string, unknown>): boolean {
  if (tool === "Write") {
    const path = String(input.file_path ?? "");
    return count(input.content) > (existsSync(path) ? count(readFileSync(path, "utf8")) : 0);
  }
  if (tool === "Edit") return count(input.new_string) > count(input.old_string);
  return count(input) > 0;
}

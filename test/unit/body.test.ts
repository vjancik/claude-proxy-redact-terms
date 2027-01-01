import { describe, expect, test } from "bun:test";
import { redactBody } from "../../src/body.ts";
import { handleToolHook } from "../../src/hooks.ts";
import { load } from "../helpers.ts";

const config = load(`terms = ["Acme"]`);
const user = (...content: unknown[]) => ({ model: "m", messages: [{ role: "user", content }] });
const run = (body: unknown) => JSON.stringify(redactBody(body, config));

describe("requests", () => {
  test("system, text, tool results, tool inputs and tool schemas", () => {
    const out = run({
      system: [{ type: "text", text: "Acme" }],
      tools: [{ name: "t", description: "Acme", input_schema: { properties: { a: { enum: ["Acme"] } } } }],
      messages: [
        { role: "user", content: "Acme" },
        {
          role: "assistant",
          content: [{ type: "tool_use", id: "toolu_1", name: "t", input: { type: "Acme", name: ["Acme"] } }],
        },
        {
          role: "user",
          content: [
            { type: "tool_result", tool_use_id: "toolu_1", is_error: true, content: [{ type: "text", text: "Acme" }] },
          ],
        },
      ],
      some_future_field: { nested: "Acme" },
    });
    expect(out).not.toContain("Acme");
    expect(out.match(/\[REDACTED\]/g)!.length).toBe(8);
  });
  test("unrelated bodies are unchanged", () => {
    const body = user({ type: "text", text: "hello", cache_control: { type: "ephemeral" } });
    expect(redactBody(body, config)).toEqual(body);
  });
  test("signed and billing fields are untouched", () => {
    const body = {
      system: [{ type: "text", text: "x-anthropic-billing-header: cc_version=acme;" }],
      ...user({ type: "thinking", thinking: "ok", signature: "Acme+/x" }),
    };
    expect(redactBody(body, config)).toEqual(body);
  });
  test("thinking that mentions a term is dropped", () => {
    const out = run(
      user(
        { type: "thinking", thinking: "about Acme", signature: "s" },
        { type: "redacted_thinking", data: "d" },
        { type: "text", text: "hi" },
      ),
    );
    expect(out).not.toContain("thinking");
    expect(out).toContain("hi");
  });
  test("images and PDFs are withheld, text documents redacted", () => {
    const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } };
    const out = run(
      user(
        { type: "tool_result", tool_use_id: "x", content: [image] },
        { ...image, type: "document" },
        { type: "document", source: { type: "text", media_type: "text/plain", data: "Acme" } },
      ),
    );
    expect(out).not.toContain("AAAA");
    expect(out).not.toContain("Acme");
    expect(out).toContain("[image withheld by claude-filter]");
    const allowed = load(`images = "allow"\nterms = ["Acme"]`);
    expect(redactBody(user(image), allowed)).toEqual(user(image));
  });
  test("tool names and field names that can't be replaced are refused", () => {
    expect(() => run({ tools: [{ name: "mcp__acme__query" }] })).toThrow("tool name");
    expect(() => run({ tools: [{ name: "t", input_schema: { properties: { acme_id: {} } } }] })).toThrow("field name");
    const allowed = load(`terms = ["Acme"]\nallow = ["mcp__acme"]`);
    expect(() => redactBody({ tools: [{ name: "mcp__acme__query" }] }, allowed)).not.toThrow();
  });
  test("is deterministic, so prompt caching keeps working", () =>
    expect(run(user({ type: "text", text: "Acme x" }))).toBe(run(user({ type: "text", text: "Acme x" }))));
});

describe("tool hooks", () => {
  const pre = (tool_name: string, tool_input: Record<string, unknown>) =>
    JSON.stringify(handleToolHook({ hook_event_name: "PreToolUse", tool_name, tool_input }, config));
  test("placeholders can't be written or queried", () => {
    expect(pre("Write", { file_path: "nope.txt", content: "a [REDACTED:X]" })).toContain("deny");
    expect(pre("Edit", { old_string: "a", new_string: "[REDACTED]" })).toContain("deny");
    expect(pre("Bash", { command: "psql -c \"select * from t where name = '[REDACTED]'\"" })).toContain("deny");
    expect(pre("mcp__db__query", { sql: "[REDACTED:X]" })).toContain("deny");
  });
  test("normal calls pass", () => {
    expect(pre("Edit", { old_string: "a", new_string: "b" })).toBe("{}");
    expect(pre("Edit", { old_string: "'[REDACTED]' a", new_string: "'[REDACTED]' b" })).toBe("{}");
    expect(pre("Bash", { command: "ls" })).toBe("{}");
  });
  test("tool output keeps its shape", () => {
    const tool_response = { stdout: "Acme", stderr: "", interrupted: false, isImage: false };
    expect(handleToolHook({ hook_event_name: "PostToolUse", tool_response }, config)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        updatedToolOutput: { ...tool_response, stdout: "[REDACTED]" },
      },
    });
  });
});

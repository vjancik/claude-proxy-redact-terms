// Runs the real Claude Code binary against a fake local API and checks every byte the API receives.
// Uses dummy data and a dummy key; nothing leaves this machine. Skipped when Claude Code isn't found.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { ConfigSource } from "../../src/config.ts";
import { getHealth, stopProxy } from "../../src/daemon.ts";
import { install, uninstall } from "../../src/install.ts";

function findClaude(): string | null {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  const name = process.platform === "win32" ? "claude.exe" : "claude";
  const extensions = join(homedir(), ".vscode", "extensions");
  const bundled = existsSync(extensions)
    ? readdirSync(extensions)
        .filter((d) => d.startsWith("anthropic.claude-code-"))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
        .map((d) => join(extensions, d, "resources", "native-binary", name))
    : [];
  return bundled.find((p) => existsSync(p)) ?? Bun.which("claude");
}

const claude = findClaude();
const base = realpathSync(mkdtempSync(join(tmpdir(), "claude-filter-e2e-")));
const root = join(base, "project");
const bodies: string[] = [];
let api: ReturnType<typeof Bun.serve>;
let port = 0;

const steps: [string, Record<string, unknown>][] = [
  ["Bash", { command: "cat bash-ok.txt", description: "x" }],
  ["Bash", { command: "cat bash-fail.txt; exit 1", description: "x" }],
  ["Read", { file_path: join(root, "code.ts") }],
  ["Grep", { pattern: "grepline", path: join(root, "grep.txt"), output_mode: "content" }],
  ["Edit", { file_path: join(root, "code.ts"), old_string: "const bug = 1;", new_string: "const bug = 2;" }],
  ["Write", { file_path: join(root, "new.txt"), content: "name = [REDACTED]" }],
];

function reply(body: any): Response {
  const done = (JSON.stringify(body.messages).match(/"type":"tool_result"/g) ?? []).length;
  const step = body.tools?.length ? steps[done] : undefined;
  const block = step
    ? { type: "tool_use", id: `toolu_e2e${done}`, name: step[0], input: {} }
    : { type: "text", text: "" };
  const delta = step
    ? { type: "input_json_delta", partial_json: JSON.stringify(step[1]) }
    : { type: "text_delta", text: "done" };
  const events: [string, object][] = [
    [
      "message_start",
      {
        message: {
          id: `msg_${done}`,
          type: "message",
          role: "assistant",
          model: body.model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      },
    ],
    ["content_block_start", { index: 0, content_block: block }],
    ["content_block_delta", { index: 0, delta }],
    ["content_block_stop", { index: 0 }],
    [
      "message_delta",
      { delta: { stop_reason: step ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
    ],
    ["message_stop", {}],
  ];
  return new Response(
    events.map(([type, d]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`).join(""),
    {
      headers: { "content-type": "text/event-stream" },
    },
  );
}

async function run(prompt: string, ...flags: string[]) {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined && !/^(CLAUDE|ANTHROPIC|OTEL)/.test(k)) env[k] = v;
  Object.assign(env, {
    CLAUDE_CONFIG_DIR: join(base, "config"),
    ANTHROPIC_API_KEY: "sk-ant-dummy",
    DISABLE_AUTOUPDATER: "1",
    CLAUDE_CODE_MAX_RETRIES: "0",
  });
  const child = Bun.spawn([claude!, "-p", prompt, "--allowedTools", "Bash,Read,Grep,Edit,Write", ...flags], {
    cwd: root,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = (await new Response(child.stdout).text()) + (await new Response(child.stderr).text());
  await child.exited;
  return output;
}

const received = () => bodies.join("\n");
function transcripts(): string {
  const dir = join(base, "config", "projects");
  return readdirSync(dir, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => readFileSync(join(dir, f), "utf8"))
    .join("\n");
}

beforeAll(() => {
  api = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const text = await req.text();
      bodies.push(req.url + "\n" + text);
      return new URL(req.url).pathname.endsWith("/messages")
        ? reply(JSON.parse(text))
        : Response.json({ input_tokens: 1 });
    },
  });
  mkdirSync(root);
  const file = (name: string, text: string) => writeFileSync(join(root, name), text);
  file("bash-ok.txt", "Acme-bashok");
  file("bash-fail.txt", "Acme-bashfail");
  file("code.ts", `const client = "Acme-read";\nconst bug = 1;\n`);
  file("grep.txt", "grepline Acme-grep");
  file("terms.txt", "Nimbus\nAcme\n");
  file("mention.txt", "Acme-mention");
  file("CLAUDE.md", "Acme-claudemd");
  const git = (...args: string[]) =>
    spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: root });
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "Acme-commit");

  install(root);
  const path = join(root, "claude-filter.toml");
  writeFileSync(
    path,
    readFileSync(path, "utf8")
      .replace("term_files = [", `term_files = [ "terms.txt",`)
      .replace("\nterms = [", `\nterms = [ "Pattern", "Command", "Object",`)
      .replace("\nimages", `\nupstream = "http://127.0.0.1:${api.port}"\nimages`),
  );
  port = new ConfigSource(root).load().port;
});

afterAll(async () => {
  await stopProxy(port, root);
  api.stop(true);
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test.skipIf(!claude)(
  "nothing sensitive reaches the API",
  async () => {
    const output = await run("Acme-prompt, see @mention.txt");
    expect(output).toContain("done");
    expect(bodies.length).toBeGreaterThan(steps.length);
    expect(received().match(/acme-?\w*/gi)).toBeNull();
    // Claude Code's own field names stay, even though they're on the list as ordinary words.
    expect(received()).toContain('"pattern":');
    expect(received()).toContain('"command":');
    // Proves each channel was really exercised rather than simply absent.
    for (const channel of ["bashok", "bashfail", "read", "grep", "mention", "commit", "prompt"]) {
      expect(received()).toContain(`[REDACTED]-${channel}`);
    }
    console.log("CLAUDE.md loaded in this run:", received().includes("[REDACTED]-claudemd"));
  },
  120_000,
);

test.skipIf(!claude)("Claude can edit a file next to hidden values", () => {
  expect(readFileSync(join(root, "code.ts"), "utf8")).toBe(`const client = "Acme-read";\nconst bug = 2;\n`);
});

test.skipIf(!claude)("Claude can't write placeholders", () => {
  expect(existsSync(join(root, "new.txt"))).toBe(false);
  expect(received()).toContain("Placeholders stand for real values");
});

test.skipIf(!claude)("successful tool output is also clean in the local transcript", () => {
  const text = transcripts();
  for (const channel of ["bashok", "read", "grep"]) expect(text).not.toContain(`Acme-${channel}`);
});

test.skipIf(!claude)(
  "a broken config stops everything",
  async () => {
    const path = join(root, "claude-filter.toml");
    const good = readFileSync(path, "utf8");
    const before = bodies.length;
    writeFileSync(path, good + "\nmin_lenght = 3\n");
    const output = await run("hello");
    writeFileSync(path, good);
    expect(bodies.length).toBe(before);
    console.log("message shown:", output.trim().slice(0, 300));
  },
  60_000,
);

test.skipIf(!claude)(
  "warnings reach the user but not Claude",
  async () => {
    const path = join(root, "claude-filter.toml");
    const good = readFileSync(path, "utf8");
    const before = bodies.length;
    writeFileSync(path, good.replace("terms = [", `terms = [ "qx",`));
    const output = await run("hello", "--output-format", "stream-json", "--verbose");
    writeFileSync(path, good);
    // VS Code shows "informational" messages in the conversation.
    const notices = output
      .split("\n")
      .filter((l) => l.includes('"subtype":"informational"') && l.includes("only 2 characters"));
    expect(notices.length).toBe(1);
    expect(bodies.length).toBeGreaterThan(before);
    expect(bodies.slice(before).join("\n")).not.toContain("only 2 characters");
  },
  60_000,
);

test.skipIf(!claude)(
  "prompts are blocked when the session bypasses the proxy",
  async () => {
    const path = join(root, ".claude", "settings.local.json");
    const good = readFileSync(path, "utf8");
    const settings = JSON.parse(good);
    settings.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${api.port}`;
    writeFileSync(path, JSON.stringify(settings));
    const before = bodies.length;
    const output = await run("Acme hello");
    writeFileSync(path, good);
    expect(bodies.slice(before).filter((b) => b.includes("/messages"))).toEqual([]);
    console.log("message shown:", output.trim().slice(0, 300));
  },
  60_000,
);

test.skipIf(!claude)("uninstall restores the settings", async () => {
  expect(await getHealth(port)).toMatchObject({ app: "claude-filter", root });
  uninstall(root);
  expect(JSON.parse(readFileSync(join(root, ".claude", "settings.local.json"), "utf8"))).toEqual({});
});

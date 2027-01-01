# Could claude-filter be a Claude Code plugin?

**Status: shelved on 2027-01-01. The proxy stays.** A plugin could do the filtering without a proxy and without Bun, but it doesn't work by default for Team and Enterprise users, and it runs in an environment we don't control.

Everything marked "tested" was tried with Claude Code 2.1.358 on Windows, in `claude -p`, against a fake local API with dummy data. The rest comes from the [plugin](https://code.claude.com/docs/en/plugins/overview) and [mod](https://code.claude.com/docs/en/plugins/mods/overview) docs as of that date.

## How it would work

A plugin can contain a **mod**: JavaScript handlers that run inside Claude Code. The `http.fetch` event also fires for Claude Code's own API requests, with the uncompressed body, and a handler can change them. This needs Claude Code 2.1.321 or later.

By itself that isn't safe. Claude Code skips a mod that crashes or doesn't load, and the request goes out unfiltered. The fix is to set `ANTHROPIC_BASE_URL` to an address where nothing listens, and let the mod send each request to the real one. Without a working mod, no request can leave.

```js
// hooks/register.js, listed in hooks/hooks.json as { "modules": ["./register.js"] }
const DEAD = "http://127.0.0.1:9"; // the project's ANTHROPIC_BASE_URL

export function register(on) {
  on("http.fetch", async ($, e, next) => {
    const own = next.origin.plugin === "engine" && next.origin.tier === "core";
    if (!own || !e.url.startsWith(DEAD + "/")) return next(e);
    return next({
      ...e,
      url: e.url.replace(DEAD, "https://api.anthropic.com"),
      init: { ...e.init, body: redact(e.init.body) }, // redact() stands for our matcher
    });
  }).catch(async ($, e, next) => (next.called ? next(e) : { deny: "claude-filter failed" }));
}
```

### Test results

The test mod replaced one fixed word. It caught the word in the prompt, `CLAUDE.md`, an `@file` mention, a commit message, and the output of both successful and failed Bash commands.

| Situation                                   | Requests sent | Leaked     |
| ------------------------------------------- | ------------- | ---------- |
| Mod works, dead address                     | 3             | nothing    |
| Mod crashes, dead address                   | 0             | nothing    |
| Mod doesn't load, dead address              | 0             | nothing    |
| No filtering mod, dead address              | 0             | nothing    |
| Mod crashes or doesn't load, normal address | 3             | everything |

## What it would improve

- No Bun, background process or port.
- Install and update through Claude Code. The marketplace is a JSON file in this repository, and a private repository works for anyone who can clone it.

## Why we shelved it

- **Team and Enterprise logins.** Claude Code loads a [built-in guard](https://code.claude.com/docs/en/plugins/mods/admin#know-what-happens-by-default) for these, and on any machine with managed settings. It keeps `http.fetch` events for Claude Code's own requests away from mods that users install themselves. With the dead address, nothing would leak, but Claude Code couldn't reach the API at all unless an administrator installs the mod. The proxy has no such limit.
- **We don't control the runtime.** The proxy runs on the user's Bun, and we start it with our own flags. A mod runs in a worker inside Claude Code:
  - There is no `Bun`, `process`, `Buffer` or `require`, and `new Function` throws (tested). Files and processes are only reachable through the mods API.
  - Plain loops ran about 13 times slower than in Bun, and one regex took 5 ms instead of 1 ms (tested, one run each). The likely reason is that Claude Code is compiled ahead of time, and [such executables interpret code they load at run time](https://bun.com/docs/compiler/compatibility). With a large word list, the first pass over a long conversation could take seconds.
  - A handler that runs for more than 40 seconds is skipped.
- **More likely to break.** Both versions depend on the format of API requests. The mod would also depend on the mods API, which is new and has changed often in recent versions. With the dead address, a break should block requests, not leak them.
- **Setup doesn't get simpler.** We found no way for a plugin to set `ANTHROPIC_BASE_URL`, so each project would still need a setup command, as it does now with `claude-filter init`.
- **Porting.** Matching and redaction would mostly carry over. Config loading, word lists, hooks and the command line use Bun or Node APIs and would need rewriting.

## Other ways to use plugins

- **Only settings-style hooks in a plugin.** Not enough: hooks miss failed Bash output, `@file` mentions and commit messages. The proxy exists for that reason.
- **A plugin that installs the proxy's hooks.** It would still need Bun and a setup command per project, so it adds little to `claude-filter init`.
- **Anthropic's directory.** It [refuses plugins with hooks](https://code.claude.com/docs/en/plugins/publish#submit-to-anthropics-directory) from organizations that aren't verified.

## When to look again

- The guard lets user-installed mods handle model requests, or offers a way for users to allow it.
- A plugin can set environment variables such as `ANTHROPIC_BASE_URL`.

Still to test in that case: a real login, the VS Code panel, subagents, compaction, and speed with a large word list.

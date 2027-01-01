# claude-filter

Hides chosen words, phrases and secrets from Claude Code. A small local proxy replaces them with `[REDACTED]` in every request before it leaves your machine. If a request can't be made safe, it isn't sent.

Needs [Bun](https://bun.com) and Claude Code 2.1.295 or later.

## Install

Run this once in the claude-filter folder to get a global `claude-filter` command:

```bash
bun install
bun link
```

## Add it to a project

In the project folder:

```bash
claude-filter init
```

Then add your terms to `claude-filter.toml` in that project and restart Claude Code there. `init` also updates `.claude/settings.local.json` and adds both files to `.gitignore`.

Keep the claude-filter folder where it is, because projects point to it. If you move it, run `bun link` in the new location and `claude-filter update` in each project.

## Choose what to hide

```toml
terms = ["Project Nimbus", "Acme"]

[[rule]]
term = "IRIS"
case = "sensitive"
label = "CLIENT_A"      # Claude sees [REDACTED:CLIENT_A]
```

| Option       | Default         | Effect                                                                                     |
| ------------ | --------------- | ------------------------------------------------------------------------------------------ |
| `case`       | `"insensitive"` | `"sensitive"` matches upper and lower case exactly                                         |
| `accents`    | `"ignore"`      | Novak also matches Novák; `"exact"` turns this off                                         |
| `separators` | `"flexible"`    | Project Nimbus also matches `project_nimbus` and `ProjectNimbus`; `"exact"` turns this off |
| `boundary`   | `"word"`        | Acme matches `AcmeClient` but not `acmeology`; `"none"` matches anywhere                   |
| `plural`     | `true`          | Also matches -s, -es and -ies                                                              |
| `suffixes`   | `[]`            | Extra endings, such as `["ov", "om"]`                                                      |
| `typos`      | `0`             | Tolerates 1 or 2 typos; can cause false matches                                            |
| `encoded`    | `false`         | Also matches base64 and hex forms                                                          |

Set options under `[defaults]` or on a single `[[rule]]`. Rules can also use `regex`, and `allow` lists exceptions. Values in `.env` files are hidden automatically.

See [config examples](docs/config-examples.md) for names, word lists, patterns and secrets, each with what Claude sees.

### Load existing word lists

```toml
term_files = ["clients.txt"]             # uses [defaults]

[[rule]]
term_files = ["C:/lists/people.csv"]     # can be shared between projects
case = "sensitive"
label = "PERSON"
```

- **`.txt`** files have one term per line, so `Acme, Inc.` stays together.
- **`.csv`** files are separated by commas, or by semicolons as Excel writes them in some countries. Put quotes around values that contain either. Every value becomes a term, so use a plain list rather than a table export.
- Files must be UTF-8. A missing or unreadable list is an error and blocks prompts, because its terms would go unprotected.
- Keep lists out of git. You get a warning if a list inside the project isn't ignored.

### How many terms

Lists of up to 100,000 terms work well. Two kinds of rules are slower, because each one scans all new text:

- **`typos`**: a warning above 10 terms and an error above 500. Set it on single rules, not under `[defaults]`.
- **`regex`**: usually fast, with a warning for patterns that are slow on long text.

With large lists, ordinary words are the bigger problem: a client called "Target" would be hidden all over your code. `claude-filter check` warns about common ones; `case = "sensitive"` helps.

Changes apply from the next request. Changing terms during a conversation can make Claude lose its earlier reasoning, so a new session is better.

## Commands

Run these in the project folder as `claude-filter <command>`.

| Command                                    | Purpose                                                                              |
| ------------------------------------------ | ------------------------------------------------------------------------------------ |
| `init`                                     | Add the filter to a project                                                          |
| `update`                                   | Refresh the hooks of a project that already uses the filter; accepts several folders |
| `check`                                    | List all errors and warnings, and which `.env` values are hidden                     |
| `test "some text"` or `test --file <path>` | Show what Claude would see                                                           |
| `status`                                   | Show whether the proxy is running and how much it has hidden                         |
| `stop`                                     | Stop the proxy; it restarts with the next prompt                                     |
| `uninstall`                                | Remove the filter from a project                                                     |

## Errors and warnings

- **Errors**, such as an unknown option or an invalid regex, block every prompt until they're fixed. The message lists what's wrong.
- **Warnings**, such as a very short term or a slow regex, don't stop anything. They appear once per session with your first prompt, and again if they change. Claude doesn't see them.

`claude-filter check` shows the full list and exits with code 1 on errors.

## Update older projects

Changes to the filter's code apply to every project automatically. If the hooks themselves are out of date, or you changed `port`, a warning or blocked prompt tells you. Then run:

```bash
claude-filter update                       # the current project
claude-filter update ../shop ../website    # several projects
```

`update` never changes `claude-filter.toml`. If a newer version no longer accepts something in it, fix the errors it lists by hand.

## What it doesn't cover

- **Text your rules don't match**, such as paraphrases, unlisted names or unusual encodings. For database rows, use `regex` rules or avoid selecting sensitive columns.
- **Local files.** Claude Code's transcripts on your machine can still contain prompts, `@file` contents and failed command output in the original.
- **Other network traffic**, such as `curl`, MCP servers and web fetches.
- **Claude Code sessions in the cloud**, or any session started without this project's settings.

Images and PDFs are withheld by default because they can't be searched. An MCP tool whose name contains a term blocks requests until you rename it or add it to `allow`.

## How it works

- `src/term-index.ts` finds all terms in one pass over the text, so the number of terms hardly matters.
- `src/proxy.ts` receives Claude Code's requests, and `src/body.ts` redacts them, then checks the result again.
- A prompt hook starts the proxy and blocks the prompt if the config is invalid or the session bypasses the proxy.
- Tool hooks clean successful tool output in local transcripts, and stop Claude putting placeholders into files, commands and queries.

## Development

```bash
bun run test:quick   # everything except test/claude
bun test             # all tests
bun fmt
bun check
```

| Folder             | Tests                                         | Needs Claude Code |
| ------------------ | --------------------------------------------- | ----------------- |
| `test/unit`        | Matching, config and request redaction        | No                |
| `test/integration` | The command line, hooks and a running proxy   | No                |
| `test/claude`      | The real Claude Code against a fake local API | Yes               |

`bun install` turns on a pre-commit hook that formats staged files, type checks the project and runs the quick tests. If a file is only partly staged, the hook stops so that unfinished changes aren't committed: stage the rest, or put it away with `git stash --keep-index`.

Run `bun test` after updating Claude Code: `test/claude` checks that nothing sensitive reaches the API.

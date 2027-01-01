import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_FILE, ConfigSource } from "../src/config.ts";

export function project(toml: string, files: Record<string, string> = {}): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "claude-filter-")));
  writeFileSync(join(root, CONFIG_FILE), toml.includes("port =") ? toml : `port = 40000\n${toml}`);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content);
  return root;
}
export const load = (toml: string, files?: Record<string, string>) => new ConfigSource(project(toml, files)).load();
export const redact = (toml: string, text: string, files?: Record<string, string>) =>
  load(toml, files).matcher.redact(text);

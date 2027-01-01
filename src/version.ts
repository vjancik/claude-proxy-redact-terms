// A hash of the source, so that a proxy still running older code is replaced after an update.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const hash = new Bun.CryptoHasher("sha256");
for (const file of readdirSync(import.meta.dir).sort()) hash.update(readFileSync(join(import.meta.dir, file)));
export const VERSION = hash.digest("hex").slice(0, 12);

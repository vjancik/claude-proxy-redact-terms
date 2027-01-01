import { describe, expect, test } from "bun:test";
import { load, redact } from "../helpers.ts";

const R = "[REDACTED]";
const nimbus = `terms = ["Project Nimbus"]`;
const acme = `terms = ["Acme"]`;

describe("separators", () => {
  for (const text of [
    "Project Nimbus",
    "project_nimbus",
    "PROJECT-NIMBUS",
    "ProjectNimbus",
    "projectNimbus",
    "project.nimbus",
    "Project  \n  Nimbus",
    "project%20nimbus",
    "Project\\nNimbus",
    "Project\\u0020Nimbus",
    "Project&nbsp;Nimbus",
    "Project\u00a0Nimbus",
    "Pro\u200bject Nimbus",
    `"Project","Nimbus"`.slice(1, -1),
    "Project          | Nimbus",
    "Project\n    12\tNimbus",
    "Project\n12→// Nimbus",
  ])
    test(JSON.stringify(text), () => expect(redact(nimbus, `a ${text} b`)).toBe(`a ${R} b`));

  test("exact", () => {
    const toml = `${nimbus}\n[defaults]\nseparators = "exact"`;
    expect(redact(toml, "project nimbus project_nimbus")).toBe(`${R} project_nimbus`);
  });
  test("parts alone are kept", () =>
    expect(redact(nimbus, "a project about nimbus clouds")).toBe("a project about nimbus clouds"));
});

describe("boundaries and endings", () => {
  const cases: [string, string][] = [
    ["AcmeClient", `${R}Client`],
    ["myAcmeStore", `my${R}Store`],
    ["AcmeStore", `${R}Store`],
    ["ACME_ID", `${R}_ID`],
    ["ACMEClient", `${R}Client`],
    ["acme2", `${R}2`],
    ["Acmes", R],
    ["Acme's", `${R}'s`],
    ["AcmesClient", `${R}Client`],
    ["acmeology", "acmeology"],
    ["pacme", "pacme"],
    ["C:\\acme\\x", `C:\\${R}\\x`],
    ["\\nacme", `\\n${R}`],
    ["mail@acme.com", `mail@${R}.com`],
  ];
  for (const [input, output] of cases) test(input, () => expect(redact(acme, input)).toBe(output));

  test("boundary none", () =>
    expect(redact(`${acme}\n[defaults]\nboundary = "none"`, "pacmeology")).toBe(`p${R}ology`));
  test("no plural", () => expect(redact(`${acme}\n[defaults]\nplural = false`, "Acmes Acme")).toBe(`Acmes ${R}`));
  test("-y becomes -ies", () =>
    expect(redact(`terms = ["Secret Entity"]`, "secret entities, secret entity")).toBe(`${R}, ${R}`));
  test("custom suffixes", () =>
    expect(redact(`terms = ["Novák"]\n[defaults]\nsuffixes = ["ovi", "om"]`, "Novákovi Novakom Novakova")).toBe(
      `${R} ${R} Novakova`,
    ));
  test("numbers", () =>
    expect(redact(`terms = ["12345"]`, "12345 x12345y 123456 012345")).toBe(`${R} x${R}y 123456 012345`));
});

describe("case and accents", () => {
  const iris = `[[rule]]\nterm = "IRIS"\ncase = "sensitive"\nlabel = "C1"`;
  test("case sensitive", () =>
    expect(redact(iris, "IRIS iris Iris IRISClient")).toBe("[REDACTED:C1] iris Iris [REDACTED:C1]Client"));
  for (const text of [
    "Jančík",
    "JANČÍK",
    "Jancik",
    "Janc\u030ci\u0301k",
    "Jan\\u010d\\u00edk",
    "Jan%C4%8D%C3%ADk",
    "Jan&#269;&#237;k",
  ]) {
    test(JSON.stringify(text), () => expect(redact(`terms = ["Jančík"]`, `x ${text} y`)).toBe(`x ${R} y`));
  }
  test("exact accents", () => {
    const toml = `terms = ["Jančík"]\n[defaults]\naccents = "exact"`;
    expect(redact(toml, "Jancik Jančík Janc\u030ci\u0301k")).toBe(`Jancik ${R} ${R}`);
  });
  test("offsets survive surrounding unicode", () => expect(redact(acme, "😀 ß ﬁ Acme 😀")).toBe(`😀 ß ﬁ ${R} 😀`));
});

describe("typos", () => {
  const toml = `[[rule]]\nterm = "Project Nimbus"\ntypos = 1`;
  for (const text of ["Project Nimbsu", "Projct Nimbus", "projectnimbuss", "ProjectNinbus"])
    test(text, () => expect(redact(toml, text)).toBe(R));
  test("two typos are kept", () => expect(redact(toml, "Projct Nmbus")).toBe("Projct Nmbus"));
  test("short terms are rejected", () =>
    expect(() => load(`[[rule]]\nterm = "Iris"\ntypos = 1`)).toThrow("at least 5"));
});

describe("regex, allow, labels", () => {
  test("template email rule", () => {
    expect(
      redact(
        `[[rule]]\nregex = '(?<![\\w.+-])[\\w.+-]+@[\\w-]+(?:\\.[\\w-]+)+'\nlabel = "EMAIL"`,
        "to jan.novak@example.co.uk, ok",
      ),
    ).toBe("to [REDACTED:EMAIL], ok");
  });
  test("allow", () =>
    expect(redact(`terms = ["Acme"]\nallow = ["acme-docs"]`, "acme-docs acme-x")).toBe(`acme-docs ${R}-x`));
  test("overlapping terms merge", () => expect(redact(`terms = ["Acme", "Acme Corp"]`, "Acme Corp")).toBe(R));
});

describe(".env secrets", () => {
  const toml = `[secrets]\nenv_files = [".env"]`;
  const env = {
    ".env": `KEY='s3cr3t/Value+1'\nexport DB=postgres://app:p%40ssw0rd@db.host/x # note\nNODE_ENV=production\nPORT=3000\nAPP=http://localhost:3000\nPEM="line-one-is-long-enough\\nline-two-is-long-enough"\n`,
  };
  const value = "s3cr3t/Value+1";
  for (const form of [value, encodeURIComponent(value), Buffer.from(value).toString("hex")]) {
    test(form, () => expect(redact(toml, `x${form}y`, env)).toBe("x[REDACTED:KEY]y"));
  }
  for (const prefix of ["", "a", "ab", "user:"]) {
    test(`base64 after "${prefix}"`, () =>
      expect(redact(toml, Buffer.from(prefix + value + "tail").toString("base64"), env)).toContain("[REDACTED:KEY]"));
  }
  test("password outside its URL", () =>
    expect(redact(toml, "pw p@ssw0rd p%40ssw0rd", env)).toBe("pw [REDACTED:DB] [REDACTED:DB]"));
  test("multi-line value by line", () =>
    expect(redact(toml, "> line-two-is-long-enough", env)).toBe("> [REDACTED:PEM]"));
  test("harmless values are kept", () =>
    expect(redact(toml, "production 3000 http://localhost:3000", env)).toBe("production 3000 http://localhost:3000"));
});

describe("config mistakes are errors that don't quote terms", () => {
  const bad: [string, string][] = [
    [`[defaults]\nsensitive = true`, "unknown option"],
    [`terms = "Acme"`, "must be a list"],
    [`[[rule]]\nlabel = "x"`, "exactly one of"],
    [`[[rule]]\nregex = "("`, "invalid regex"],
    [`[[rule]]\nregex = "a*"`, "empty text"],
    [`terms = ["redacted"]`, "placeholder"],
    [`terms = ["Topsecret" "x"]`, "not valid TOML"],
    [`[[rule]]\nterm = "--"`, "at least one letter"],
  ];
  for (const [toml, message] of bad) test(toml, () => expect(() => load(toml)).toThrow(message));
  test("no term in message", () => {
    try {
      load(`terms = ["Topsecret" "x"]`);
    } catch (e) {
      expect((e as Error).message).not.toContain("Topsecret");
    }
  });
});

test("keeps positions right between plain text, accents and escapes", () => {
  const plain = "plain text, 100 % of it & more";
  const hidden = ["Acme", "Ácme", "\\u0061cme", "%41cme"];
  const parts = [plain, "Acme", "č😀ß", "Ácme", "\\u0061cme", plain, "%41cme", "&amp;", "Acme", "\\", "č"];
  expect(redact(acme, parts.join("|"))).toBe(parts.map((p) => (hidden.includes(p) ? R : p)).join("|"));
});

test("large input stays fast", () => {
  const terms = Array.from({ length: 300 }, (_, i) => `"Client${String.fromCharCode(97 + (i % 26))}x Name${i}"`).join(
    ",",
  );
  const { matcher } = load(`terms = [${terms}]`);
  const text = "const value = compute(row.project, 42); // Příklad řádku kódu\n".repeat(16000);
  const start = performance.now();
  matcher.redact(text);
  const ms = performance.now() - start;
  console.log(`1 MB, 300 terms: ${Math.round(ms)} ms`);
  expect(ms).toBeLessThan(3000);
});

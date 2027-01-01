# Config examples

Copy what you need into your project's `claude-filter.toml`. The [README](../README.md#choose-what-to-hide) lists every option and its default.

**Words and names**

- [Hide a few names](#hide-a-few-names)
- [Tell Claude what was hidden](#tell-claude-what-was-hidden)
- [Match upper and lower case exactly](#match-upper-and-lower-case-exactly)
- [Match a phrase only as written](#match-a-phrase-only-as-written)
- [Match inside longer words](#match-inside-longer-words)
- [Add word endings](#add-word-endings)
- [Tell accented names apart](#tell-accented-names-apart)
- [Catch misspellings](#catch-misspellings)
- [Keep some text visible](#keep-some-text-visible)

**Word lists**

- [One term per line](#one-term-per-line)
- [Comma-separated values](#comma-separated-values)
- [Share lists between projects](#share-lists-between-projects)

**Patterns**

- [Email addresses](#email-addresses)
- [Customer and order numbers](#customer-and-order-numbers)
- [Phone numbers](#phone-numbers)
- [IP addresses and internal hosts](#ip-addresses-and-internal-hosts)
- [Keys and tokens with a known prefix](#keys-and-tokens-with-a-known-prefix)
- [The value of a certain field](#the-value-of-a-certain-field)

**Secrets**

- [Values from .env files](#values-from-env-files)
- [A secret that isn't in a .env file](#a-secret-that-isnt-in-a-env-file)

**The whole file**

- [Change the defaults](#change-the-defaults)
- [Images and API address](#images-and-api-address)
- [A complete config](#a-complete-config)
- [Common mistakes](#common-mistakes)
- [Try your config](#try-your-config)

## Words and names

### Hide a few names

```toml
terms = ["Project Nimbus", "Acme"]
```

The defaults catch the forms a name usually takes in code:

| Text                            | Claude sees                     |
| ------------------------------- | ------------------------------- |
| `Project Nimbus`                | `[REDACTED]`                    |
| `project_nimbus`                | `[REDACTED]`                    |
| `class ProjectNimbusClient`     | `class [REDACTED]Client`        |
| `ACME_API_URL`                  | `[REDACTED]_API_URL`            |
| `two Acmes`                     | `two [REDACTED]`                |
| `www.acme.com`                  | `www.[REDACTED].com`            |
| `acmeology`                     | `acmeology`                     |
| `a project about nimbus clouds` | `a project about nimbus clouds` |

### Tell Claude what was hidden

A label helps Claude follow the text without knowing the real name. One rule can hold several terms, which share its label and options.

```toml
[[rule]]
terms = ["Acme", "Acme Holding"]
label = "CLIENT_A"

[[rule]]
term = "Globex"
label = "CLIENT_B"
```

| Text                       | Claude sees                                    |
| -------------------------- | ---------------------------------------------- |
| `Acme Holding sued Globex` | `[REDACTED:CLIENT_A] sued [REDACTED:CLIENT_B]` |

### Match upper and lower case exactly

Useful for names that are also ordinary words.

```toml
[[rule]]
terms = ["Target", "IRIS"]
case = "sensitive"
```

| Text                        | Claude sees                 |
| --------------------------- | --------------------------- |
| `const target = iris.value` | `const target = iris.value` |
| `Invoice for Target`        | `Invoice for [REDACTED]`    |
| `IRIS_KEY`                  | `[REDACTED]_KEY`            |
| `class TargetStore`         | `class [REDACTED]Store`     |

### Match a phrase only as written

With `separators = "exact"`, `-`, `_` and spaces are no longer interchangeable.

```toml
[[rule]]
term = "blue-42"
separators = "exact"
plural = false
```

| Text                 | Claude sees             |
| -------------------- | ----------------------- |
| `Host BLUE-42 is up` | `Host [REDACTED] is up` |
| `blue 42`            | `blue 42`               |
| `blue_42`            | `blue_42`               |

### Match inside longer words

```toml
[[rule]]
term = "globex"
boundary = "none"
plural = false
```

| Text               | Claude sees            |
| ------------------ | ---------------------- |
| `myglobexserver01` | `my[REDACTED]server01` |

Use this only for distinctive terms: a short one would match inside unrelated words. Without `plural = false`, the "s" of "server" would count as a plural and disappear too.

### Add word endings

For languages where names change their endings. English plurals (-s, -es, -ies) are included already.

```toml
[[rule]]
term = "Novák"
suffixes = ["ovi", "em", "ová"]
```

| Text            | Claude sees       |
| --------------- | ----------------- |
| `psal Novákovi` | `psal [REDACTED]` |
| `Eva Nováková`  | `Eva [REDACTED]`  |
| `novakem`       | `[REDACTED]`      |

Endings are added to the whole term. If the term itself changes, as in Němec and Němcem, list both forms.

### Tell accented names apart

By default, accents are ignored, so `Muller` also matches `Müller`. To tell them apart:

```toml
[[rule]]
term = "Müller"
accents = "exact"
```

| Text                | Claude sees             |
| ------------------- | ----------------------- |
| `Müller and Muller` | `[REDACTED] and Muller` |

### Catch misspellings

```toml
[[rule]]
term = "Oppenheimer"
typos = 1
```

| Text          | Claude sees  |
| ------------- | ------------ |
| `Openheimer`  | `[REDACTED]` |
| `Oppenhiemer` | `[REDACTED]` |
| `Openhimer`   | `Openhimer`  |

`typos = 2` allows two mistakes. Terms need at least 5 characters for 1 typo and 8 for 2. This is slow, so use it for a few important names only.

### Keep some text visible

`allow` lists exceptions to every rule.

```toml
terms = ["Acme"]
allow = ["acme-public-docs", "@acme/ui"]
```

| Text                     | Claude sees                    |
| ------------------------ | ------------------------------ |
| `see acme-public-docs`   | `see acme-public-docs`         |
| `import "@acme/ui"`      | `import "@acme/ui"`            |
| `import "@acme/billing"` | `import "@[REDACTED]/billing"` |

## Word lists

Paths start from the project folder. Add lists inside the project to `.gitignore`.

### One term per line

```toml
[[rule]]
term_files = ["clients.txt"]
label = "CLIENT"
```

`clients.txt`:

```text
Globex
Initech, Inc.
```

| Text                       | Claude sees                               |
| -------------------------- | ----------------------------------------- |
| `Globex and Initech, Inc.` | `[REDACTED:CLIENT] and [REDACTED:CLIENT]` |

### Comma-separated values

```toml
[[rule]]
term_files = ["partners.csv"]
label = "PARTNER"
```

`partners.csv`:

```text
Globex,"Initech, Inc.",Umbrella Labs
Hooli,Vandelay
```

| Text                        | Claude sees                                   |
| --------------------------- | --------------------------------------------- |
| `umbrella-labs, then Hooli` | `[REDACTED:PARTNER], then [REDACTED:PARTNER]` |

Every value becomes a term, including column headings. Use a plain list, not a table export.

### Share lists between projects

<!-- not tested: needs files outside the project -->

```toml
term_files = ["../shared/clients.txt"]      # uses [defaults]

[[rule]]
term_files = ["C:/lists/people.csv", "C:/lists/suppliers.csv"]
case = "sensitive"
label = "PERSON"
```

Changes to a list apply from the next request.

## Patterns

Use `regex` for data with a known shape, such as database rows. Put patterns in single quotes, so that backslashes need no escaping.

Patterns ignore upper and lower case unless the rule sets `case = "sensitive"`. They match anywhere, so mark the edges yourself, for example with `\b`. If a pattern starts with a repeat such as `[\w-]+`, put `(?<![\w-])` before it, or it gets slow on long text.

### Email addresses

```toml
[[rule]]
regex = '(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+'
label = "EMAIL"
```

| Text                             | Claude sees                 |
| -------------------------------- | --------------------------- |
| `7,joe.doe@example.co.uk,active` | `7,[REDACTED:EMAIL],active` |

### Customer and order numbers

```toml
[[rule]]
regex = '\bCUS-\d{6}\b'
label = "CUSTOMER_ID"
```

| Text                      | Claude sees                           |
| ------------------------- | ------------------------------------- |
| `WHERE id = 'CUS-004217'` | `WHERE id = '[REDACTED:CUSTOMER_ID]'` |
| `CUS-42`                  | `CUS-42`                              |

### Phone numbers

International numbers that start with `+`:

```toml
[[rule]]
regex = '\+\d{1,3}(?:[ .-]?\d{2,4}){2,4}\b'
label = "PHONE"
```

| Text                          | Claude sees                   |
| ----------------------------- | ----------------------------- |
| `call +420 601 234 567 today` | `call [REDACTED:PHONE] today` |
| `"+14155550123"`              | `"[REDACTED:PHONE]"`          |
| `a + 1234`                    | `a + 1234`                    |

Local formats without `+` look like any other number, so write a pattern for the exact format in your data.

### IP addresses and internal hosts

```toml
[[rule]]
regex = '\b10(?:\.\d{1,3}){3}\b'
label = "INTERNAL_IP"

[[rule]]
regex = '(?<![\w-])[\w-]+\.corp\.example\.com\b'
label = "INTERNAL_HOST"
```

| Text                             | Claude sees                          |
| -------------------------------- | ------------------------------------ |
| `ping 10.0.12.7`                 | `ping [REDACTED:INTERNAL_IP]`        |
| `https://git.corp.example.com/x` | `https://[REDACTED:INTERNAL_HOST]/x` |
| `127.0.0.1`                      | `127.0.0.1`                          |

### Keys and tokens with a known prefix

```toml
[[rule]]
regex = '\bAKIA[0-9A-Z]{16}\b'
case = "sensitive"
label = "AWS_KEY_ID"

[[rule]]
regex = '\bghp_[0-9A-Za-z]{36}\b'
case = "sensitive"
label = "GITHUB_TOKEN"
```

| Text                       | Claude sees                 |
| -------------------------- | --------------------------- |
| `id: AKIAIOSFODNN7EXAMPLE` | `id: [REDACTED:AWS_KEY_ID]` |

### The value of a certain field

`(?<=...)` means "comes after this". Claude still sees the field's name, but not its value.

```toml
[[rule]]
regex = '(?<="(?:salary|birth_date)":\s?)(?:"[^"]*"|[\d.]+)'
label = "PRIVATE"
```

| Text                           | Claude sees                            |
| ------------------------------ | -------------------------------------- |
| `{"id":7,"salary":52000}`      | `{"id":7,"salary":[REDACTED:PRIVATE]}` |
| `{"birth_date": "1990-01-31"}` | `{"birth_date": [REDACTED:PRIVATE]}`   |

## Secrets

### Values from .env files

Each value is hidden under its own name, including its base64 and hex forms. A password inside a URL is also hidden on its own.

```toml
[secrets]
env_files = [".env", ".env.staging"]
min_length = 6
ignore_keys = ["SITE_NAME"]
```

`.env`:

```text
SITE_NAME=Example Shop
NODE_ENV=production
API_KEY=zk-4417-demo-key
```

`.env.staging`:

```text
DATABASE_URL=postgres://app:demo-pass-91@db.example.com/shop
```

| Text                               | Claude sees                         |
| ---------------------------------- | ----------------------------------- |
| `curl -H "Key: zk-4417-demo-key"`  | `curl -H "Key: [REDACTED:API_KEY]"` |
| `7a6b2d343431372d64656d6f2d6b6579` | `[REDACTED:API_KEY]`                |
| `login demo-pass-91`               | `login [REDACTED:DATABASE_URL]`     |
| `Example Shop in production`       | `Example Shop in production`        |

Values shorter than `min_length` and harmless ones, such as `production`, stay visible. `claude-filter check` lists which keys are hidden and which aren't.

### A secret that isn't in a .env file

```toml
[[rule]]
term = "zk-9930-demo-key"
case = "sensitive"
separators = "exact"
boundary = "none"
encoded = true
label = "PAYMENT_KEY"
```

| Text                               | Claude sees                   |
| ---------------------------------- | ----------------------------- |
| `key=zk-9930-demo-key;`            | `key=[REDACTED:PAYMENT_KEY];` |
| `7a6b2d393933302d64656d6f2d6b6579` | `[REDACTED:PAYMENT_KEY]`      |

## The whole file

### Change the defaults

`[defaults]` applies to `terms`, `term_files`, `allow` and every rule that doesn't set the option itself.

```toml
terms = ["Acme"]

[defaults]
case = "sensitive"
plural = false

[[rule]]
term = "Globex"
case = "insensitive"
```

| Text                 | Claude sees                    |
| -------------------- | ------------------------------ |
| `Acme, acme, GLOBEX` | `[REDACTED], acme, [REDACTED]` |

### Images and API address

<!-- not tested: no text to match -->

```toml
images = "allow"                            # send images and PDFs, although they can't be searched
upstream = "https://gateway.example.com"    # only if you don't use Anthropic's API directly
```

### A complete config

```toml
port = 41234         # chosen by "claude-filter init"
images = "block"

terms = ["Project Nimbus"]
term_files = ["clients.txt"]
allow = ["acme-public-docs"]

[defaults]
suffixes = ["ovi"]

[[rule]]
terms = ["Target", "IRIS"]
case = "sensitive"
label = "PARTNER"

[[rule]]
regex = '\bCUS-\d{6}\b'
label = "CUSTOMER_ID"

[secrets]
env_files = [".env", ".env.local"]
```

`clients.txt`:

```text
Acme
Novák
```

| Text                                   | Claude sees                                                      |
| -------------------------------------- | ---------------------------------------------------------------- |
| `Target order CUS-004217 for Novákovi` | `[REDACTED:PARTNER] order [REDACTED:CUSTOMER_ID] for [REDACTED]` |

### Common mistakes

These are errors, so prompts stay blocked until you fix them:

- **Top-level options after a `[section]`.** In TOML, `terms`, `term_files`, `allow`, `port`, `images` and `upstream` must come before the first `[defaults]`, `[[rule]]` or `[secrets]`. Further down, they count as part of that section.
- **Defining something twice.** `terms`, `term_files`, `allow`, `[defaults]` and `[secrets]` can each appear once. `init` already creates them, so add to the existing ones. Only `[[rule]]` can repeat.
- **Mixing kinds in one rule.** A rule has exactly one of `term`, `terms`, `term_files` or `regex`. Write two rules with the same label instead.
- **Matching options on a `regex` rule.** Only `case` and `label` work there.
- **Spaces in a label.** Use letters, digits, `_`, `.` and `-`.

### Try your config

In the project folder:

```bash
claude-filter check                          # errors, warnings and a summary
claude-filter test "some text with Acme"     # what Claude would see
claude-filter test --file src/invoice.ts
```

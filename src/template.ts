export const TEMPLATE = `# claude-filter: text matching these rules is replaced before Claude sees it.
# This file holds sensitive terms, so keep it out of git. Changes apply from the next request.

port = __PORT__        # after changing this, run "claude-filter update"
images = "block"     # "block" withholds images and PDFs, which can't be searched; or "allow"

# Words and phrases to hide, matched using [defaults] below.
terms = [
  # "Project Nimbus",
  # "Acme",
]

# Word lists: .txt with one term per line, or .csv with separated values. Keep them out of git too.
term_files = [
  # "clients.txt",
]

# Exceptions: never hide these, even if they contain a term.
allow = [
  # "acme-public-docs",
]

[defaults]
case = "insensitive"       # or "sensitive"
accents = "ignore"         # "Novak" also matches "Novák"; or "exact"
separators = "flexible"    # "Project Nimbus" also matches project_nimbus, ProjectNimbus; or "exact"
boundary = "word"          # "Acme" matches AcmeClient and acme_id but not "acmeology"; "none" matches anywhere
plural = true              # also match -s, -es and -ies
suffixes = []              # extra endings to match, e.g. ["ov", "om"]
typos = 0                  # 1 or 2 tolerates misspellings, at the risk of false matches
encoded = false            # also match base64 and hex forms of the term as written

# Rules can override any default. The label tells Claude what was hidden: [REDACTED:CLIENT_A]
# [[rule]]
# terms = ["IRIS", "Iris Holding"]
# case = "sensitive"
# label = "CLIENT_A"

# Rules can load word lists too.
# [[rule]]
# term_files = ["people.csv"]
# case = "sensitive"
# label = "PERSON"

# Regular expressions suit data with a known shape, such as database rows. Use single quotes.
# [[rule]]
# regex = '(?<![\\w.+-])[\\w.+-]+@[\\w-]+(?:\\.[\\w-]+)+'
# label = "EMAIL"

# Values from these files are hidden, including their base64 and hex forms.
[secrets]
env_files = [".env", ".env.local"]
min_length = 6             # ignore shorter values
ignore_keys = []           # e.g. ["PUBLIC_SITE_NAME"]
`;

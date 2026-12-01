# Wiki tools from the shell (`brainatlas wiki`)

`brainatlas wiki` runs the same Wiki tools as the MCP server, in process, so a machine that can run shell commands but
cannot register an MCP server or hooks can still query, read and write a vault. The command calls the existing MCP tool
handlers; search, page reading, status, lint, path checks, secret scanning, locking, atomic writes and the Wiki log are
not duplicated. `write`, `update`, `create`, `link` and `reindex` change the Wiki; `query`, `read`, `list`, `status` and
`lint` are read-only.

```text
brainatlas wiki query <text> [--limit N] [--compact] [--provenance] | read <path> [--anchor A] [--max-chars N] | list [--type T] | status | lint | write <path> [--dry-run] [--expect-sha256 H] (content on stdin) | update <path> [--append] [--expect-sha256 H] [--frontmatter-json JSON] [--dry-run] (content on stdin) | create <entity|concept|source|summary|query> <name...> [--dry-run] (content on stdin) | link <path> [--dry-run] | reindex [--dry-run]  [--vault PATH] [--json]  (write, update and create also accept [--log-note TEXT])
```

| Subcommand | MCP tool | Arguments |
|---|---|---|
| `query <text…>` | `wiki_query` | all words after `query` joined by one space; `--limit N` (integer), `--compact` and `--provenance` are optional |
| `read <path>` | `wiki_read_page` | the path as given (`concepts/x.md`, `wiki/concepts/x.md` or with `#anchor`); `--anchor A` and `--max-chars N` are optional; `read index.md` reads the index |
| `list` | `wiki_list_pages` | `--type T` is optional |
| `status` | `wiki_status` | none |
| `lint` | `wiki_lint` | none |
| `write <path>` | `wiki_write_page` | exactly one path ending in `.md`; content (frontmatter and body) on standard input; `--expect-sha256 H`, `--log-note TEXT` and `--dry-run` are optional |
| `update <path>` | `wiki_update_page` | exactly one path ending in `.md`; body text on standard input; `--append` adds it to the existing body instead, `--section ANCHOR` replaces that one section with it, `--frontmatter-json JSON` merges frontmatter, and `--expect-sha256 H`, `--log-note TEXT` and `--dry-run` are optional |
| `create <entity\|concept\|source\|summary\|query> <name…>` | `wiki_create` | the page type, the name (all remaining words joined by one space) and optional content on standard input; `--log-note TEXT` and `--dry-run` are optional |
| `link <path>` | `wiki_add_crosslinks` | exactly one path ending in `.md`; `--dry-run` is optional |
| `reindex` | `wiki_update_index` | none; `--dry-run` is optional |

- `--vault PATH` overrides the configured vault (`BRAINATLAS_VAULT` and `config.json`). Without it, the same vault,
  config, state directory and retrieval settings as `brainatlas mcp` are used.
- `--json` prints the parsed tool value, deep-equal to what the MCP server returns for the same tool and arguments.
  Without it, text output is printed: search hits with snippets, page content, one path per line for `list`,
  pretty JSON for `status` and `lint`, and one summary line for `write`, `update`, `create` and `link`.
- Argument problems (missing or unknown subcommand, missing text or path, extra positional words, unknown option, a
  non-integer `--limit`/`--max-chars`, a path without `.md`, a malformed `--expect-sha256` or `--frontmatter-json`)
  fail with `E_ARGUMENT` before a tool is called. A tool error fails with the tool's own `E_` code and message.
- Each call starts a new Node process, loads the vault and exits by itself after the command.

## Writing a page

The page content is read from standard input as UTF-8, including the YAML frontmatter. A quoted heredoc keeps the
content literal:

```bash
brainatlas wiki write concepts/example.md <<'EOF'
---
type: concept
title: "Example"
generated: "2026-11-26"
status: confirmed
sources: []
verified: []
stale_after: "P90D"
---

# Example

Body text.
EOF
```

`concepts/example.md` and `wiki/concepts/example.md` name the same page. Missing, empty or whitespace-only input, a path that
does not end in `.md`, more than one path and input over 1 MiB are `E_ARGUMENT`; on an interactive terminal the command
does not wait for input and fails the same way.

`--expect-sha256 H` takes the 64-character SHA-256 hex digest `brainatlas wiki read` returned. A different hash on disk
is `E_CONFLICT` and nothing is written. Replacing an existing page without `--expect-sha256` is refused with
`E_SHA_REQUIRED` by default; run `brainatlas wiki read <path>` first and pass the returned hash. Creating a page needs no
hash, and `brainatlas config set writes.requireExpectedSha false` restores the old behaviour. `--vault`/`BRAINATLAS_VAULT`
choose the vault as for the read commands.

A successful write appends exactly one `write-page` entry to `wiki/log.md`. With `--json` the output is:

```json
{ "ok": true, "path": "wiki/concepts/example.md", "created": true, "updated": false, "dryRun": false, "okfFindings": [], "linkFindings": [] }
```

`sha256` is added when `--expect-sha256` was given. `created` is true when the page did not exist before; `updated` is
its negation. Without `--json` the command prints `Wrote wiki/<path> (created|updated).` and one line per OKF finding.

When the written body has local Markdown links that do not resolve, `--json` output carries them in `linkFindings`, one
item per distinct target: `{ "target": "concepts/missing.md", "severity": "error", "rule": "broken-link" }`. Targets resolve
from the page's folder; `#fragment` and `?query` are stripped, and external URLs, `#anchor`-only links and non-`.md`
targets are ignored. A link to the page itself is not broken. `linkFindings` is always present (`[]` when clean); the MCP
write tool returns the same array. Findings never block the write. `okfFindings` is the array the write tool returned for
the page as stored.

`--log-note TEXT` stores a one-line description in that call's own log record:
`- <ISO> {"action":"write-page","path":"wiki/concepts/example.md","note":"<note>"}`. The note is trimmed and must be
1 to 300 characters with no CR, LF, U+0085, U+2028, U+2029 or other C0/C1 control character; it is scanned like page
content, so a secret-like note fails with `E_SECRET_DETECTED`. An invalid note fails with `E_INVALID_INPUT`. In both
cases no page, index or log line is written. Only the page's own record gets the note; a following `update-index`
record has none. Without `--log-note` the log line is unchanged.

## Updating, creating and linking pages

`brainatlas wiki update <path>` reads body text from standard input and sends `patch: {body}`; with `--append` it sends
`patch: {append}` instead. `--section <anchor>` sends `patch: {section, content}`: only that section — its heading line
through its last non-blank line — is replaced with the standard input text, and the rest of the page, including the blank
lines after it, keeps its text; line endings follow the page's current bytes (an all-CRLF page stays all-CRLF, otherwise
the page is written with LF); the anchor is the one `wiki read --anchor` reports, and an unknown anchor fails
with `E_INVALID_INPUT: Unknown anchor.` without writing. `--frontmatter-json '{"status":"confirmed"}'` adds
`patch.frontmatter`, merged into the existing frontmatter (also with `--section`). The target page must already exist,
`--expect-sha256 H` refuses with `E_CONFLICT` when its bytes differ, and updating without it is `E_SHA_REQUIRED` by
default (the same `brainatlas wiki read <path>` hint applies).

`brainatlas wiki create <entity|concept|source|summary|query> <name…>` reads optional page content from standard input and
sends `{type, name, content}` to `wiki_create`: the same path, frontmatter, index line and `create-<type>` log action.
Each type has a template with `title`, `type`, `generated`, `status: proposed`, `sources: []`, `verified: []` and
`stale_after: P90D` frontmatter, and these body headings:

| Type | Folder | Template body headings |
|---|---|---|
| `entity` | `entities/` | `## Identity`, `## Current state`, `## Evidence`, `## History` |
| `concept` | `concepts/` | `## Summary`, `## Current state`, `## Evidence`, `## History` |
| `source` | `sources/` | `## Source`, `## Key points`, `## Reliability` |
| `summary` | `summaries/` | `## Scope`, `## Summary`, `## Sources` |
| `query` | `queries/` | `## Question`, `## Answer`, `## Evidence` |

Without standard input, or with empty standard input, the template body is used. A name with no ASCII letter or digit is
refused with `E_INVALID_INPUT`; an existing page is `E_ALREADY_EXISTS`.

Every Wiki write uses the same naming rule: each path segment is lowercase ASCII `[a-z0-9-]` with no leading, trailing or
double `-`, the file name is at most 80 characters before `.md`, the top folder is one of the five type folders or
`archive/`, and a page whose frontmatter has a type sits in that type's folder. Violations are returned in `warnings` as
`<path>: <rule>`; with `okf.level` set to `strict` the write is refused with `E_OKF_INVALID` and the same messages.
Existing pages are never renamed, and `brainatlas wiki lint` reports their violations as warnings.

`brainatlas wiki link <path>` adds a `## See also` section with links to the pages the target names (MCP
`wiki_add_crosslinks`); it never changes the linked pages.

All three follow the same standard-input rules as `write` (1 MiB, an interactive terminal is refused), return
`E_READ_ONLY` when the configured vault has `readOnly: true`, support `--dry-run`, and accept `--log-note TEXT` for
their own `update-page` or `create-<type>` log record.

## OKF findings and errors

The parsed input is checked with the same OKF rules as `wiki status`. Findings are always returned.
With `okf.level` set to `strict`, any finding with severity `error` refuses the write with `E_OKF_INVALID`, listing only
the rule ids; nothing is written. With the default `warn` level the page is written and the findings are reported.

| Code | Meaning |
|---|---|
| `E_ARGUMENT` | bad subcommand, option, path, input size or empty standard input |
| `E_READ_ONLY` | `readOnly: true` in the configuration; nothing is read from the vault or written |
| `E_INVALID_INPUT` | the frontmatter cannot be parsed |
| `E_OKF_INVALID` | strict OKF findings of severity `error` |
| `E_PATH_ESCAPE` | the path is absolute, contains `..` or a backslash, leaves `wiki/`, or names `index.md`, `log.md` or the lock file |
| `E_SECRET_DETECTED` | the path or content looks secret; the page and `wiki/log.md` stay unchanged |
| `E_CONFLICT` | the page on disk does not match `--expect-sha256` |
| `E_SHA_REQUIRED` | an existing page would be overwritten without `--expect-sha256` (default `writes.requireExpectedSha: true`) |

## Reindexing the index

```bash
brainatlas wiki reindex --json
```

`reindex` calls `wiki_update_index`: existing `wiki/index.md` lines, including their summaries, are kept byte for byte;
only pages without an entry are added and entries of deleted pages are removed. A real run appends one `update-index`
entry to `wiki/log.md`. With `--json` the output is
`{ "ok": true, "indexed": n, "added": n, "removed": n, "dryRun": false }`.

## `--dry-run`

`--dry-run` on `write`, `update`, `create`, `link` or `reindex` runs every check the real call runs — read-only mode,
standard input, path rules, the secret path and content scan, frontmatter parsing, strict OKF and the expected hash —
and writes nothing: no page, no index, no log line, no temporary file and no lock file. The JSON output carries
`"dryRun": true` (and, for `write`, `created`). With `--expect-sha256` the hash check still runs (a mismatch is
`E_CONFLICT`), but no `sha256` is returned in a dry run because no new bytes exist.

# CLI reference

Every command below is part of the installed `brainatlas` CLI. Commands marked **no** in the last column are read-only; the others write only what the column says. Supported write operations preview their changes with `--plan`.

| Command | Purpose | Writes? |
|---|---|---|
| `brainatlas wiki query\|read\|index\|list\|status\|lint` | Read-only Wiki tools from the shell; same results as the MCP read tools | no |
| `brainatlas status [--summary]` | Show installation status; `--summary` prints the short form | no |
| `brainatlas doctor` | Check installation health | no |
| `brainatlas maintain [--repo DIR]` | Report stale, broken, orphan and oversized pages | no (unless `--queue`) |
| `brainatlas maintain --fix (--plan\|--apply)` | Repair index lines, archived links and source lists; `--sources` includes source checks | `--apply` only |
| `brainatlas maintain --weekly` | Write a read-only maintenance snapshot | snapshot only |
| `brainatlas maintain --proposals list\|show <id>\|accept <id>\|reject <id>` | Review stored current-state proposals | `accept` only |
| `brainatlas compact --page wiki/<page>.md --plan\|--apply` | Move older dated sections of a long page into `wiki/archive/` without losing lines | `--apply` only |
| `brainatlas usage [--days N]` | Summarize content-free hook metrics | no |
| `brainatlas ui [--no-open] [--json]` | Experimental local panel for status, agent channels and settings (127.0.0.1 only) | panel apply only |
| `brainatlas update --from <archive> [--allowed-signers <file>]` | Install an update from a verified release archive | installation only |
| `brainatlas update --check [--pre]` | Check for the newest release (network: GitHub releases API, only when run) and print the download, verify and install commands | no |
| `brainatlas update --check --from <archive> [--allowed-signers <file>]` | Inspect a release archive without installing it | no |
| `brainatlas rollback [--to VERSION]` | Switch to the prior release, or to an installed version | installation only |
| `brainatlas module list\|add\|remove` | List, add, or remove installed modules | `add` and `remove` only |
| `brainatlas safety allow\|list\|revoke` | Review and manage fingerprinted safety allowances | `allow` and `revoke` only |
| `brainatlas adopt --plan` | Inspect existing agent setup and propose adoption | no |
| `brainatlas eval [--cases FILE] [--corpus DIR]` | Run the local retrieval evaluation | no |
| `brainatlas maintain-schedule install\|status\|remove` | Full or custom profile, experimental: install, inspect or remove the weekly maintenance timer | `install` and `remove` only |

## Guides

- [Read-only Wiki CLI](wiki-cli.md)
- [Agent setup](agents.md)
- [CLI channel](cli-channel.md)
- [Configuration](configuration.md)
- [Maintenance report](maintain.md)
- [Compact long pages](compact.md)
- [Usage summary and feedback](usage.md)
- [Troubleshooting](troubleshooting.md)

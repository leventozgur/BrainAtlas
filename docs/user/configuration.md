# Configuration

BrainAtlas keeps two kinds of settings:

- The **device config** (`config.json`) holds settings for this installation: vault path, agents, channels, hooks, semantic provider, scheduling and `readOnly`.
- The **vault standard** (`<vault>/.brainatlas/standard.json`) holds the settings that decide knowledge quality. Every device that opens the vault applies the same standard.

The vault standard is synced with the vault. `brainatlas init` writes it, and `brainatlas agent refresh` creates it when an existing vault does not have one. Refresh never overwrites an existing standard. `--plan` and `readOnly` skip the write.

## Vault standard keys

| Key | Meaning |
|---|---|
| `okf.level` | Wiki format check level: `warn` or `strict`. |
| `retrieval.budgetChars` | Maximum characters of retrieved context. |
| `retrieval.abstainThreshold` | Lowest retrieval confidence before an answer abstains. |
| `retrieval.exclude` | Vault-relative glob patterns left out of retrieval. Optional. |
| `safety.extraDenyGlobs` | Extra path deny globs for writes and sync. |

The standard also declares `standardVersion` and the minimum agent capabilities:

```json
{
  "standardVersion": 1,
  "okf": { "level": "warn" },
  "retrieval": { "budgetChars": 4000, "abstainThreshold": 0.35 },
  "safety": { "extraDenyGlobs": [] },
  "capabilities": { "minimum": { "read": true, "write": true } }
}
```

When the standard is present and valid, its values override the device config for these keys. A device config that also sets one of them keeps its value on disk, but the vault standard value is used at load time. A missing or invalid standard leaves the device values in effect. A standard written by a newer BrainAtlas is ignored until this device is updated.

## Device keys

| Key | Meaning |
|---|---|
| `keepReleases` | Installed releases kept after an update: an integer, `0` (never prune) or at least `2`. Default `2`. The current release, the rollback target and releases used by running MCP servers are always kept. |
| `capture` | What BrainAtlas tells connected agents about saving to the knowledge base: `ask` (default) or `auto`. Optional; an absent key means `ask`. |
| `writes.requireExpectedSha` | Refuse to overwrite or update an existing Wiki page without `expectedSha256`. Default `true`. Set it to `false` with `brainatlas config set writes.requireExpectedSha false` to restore the old behaviour. |

## Change a setting

```sh
brainatlas config set okf.level strict
brainatlas config unset retrieval.exclude
```

For a vault standard key the command writes the standard file and prints that the key applies to every device that uses the vault. Add `--device` to keep the old behaviour and write only the device config; the vault standard still wins at load time, so this prints a warning when the values differ.

`brainatlas config get <key>` shows the effective value. With `--json` a vault standard key also reports its `source`: `standard`, `device` or `default`.

## Feature switches

| Feature | Default | Turn on / off | Details |
|---|---|---|---|
| Prompt hook injection | on (`hooks.mode normal`) | `brainatlas config set hooks.mode economic` injects only for question-like prompts or `/sb`, `@sb`; `manual` injects only for `/sb` or `@sb` and also turns off the session-start recap; `normal` restores it | [Agent setup](agents.md) |
| Progressive disclosure | off (`hooks.disclosure` absent = `full`) | `brainatlas config set hooks.disclosure progressive`; `brainatlas config unset hooks.disclosure` restores `full` | [Retrieval](retrieval.md) |
| Semantic retrieval (Full, experimental) | off | `brainatlas config set semantic.enabled true` / `false`; needs local Ollama | [Semantic retrieval](semantic.md) |
| Search scope | `wiki/` when present; root navigation pages excluded | `brainatlas config set retrieval.exclude '["drafts/**"]'`; `[]` excludes nothing; `brainatlas config unset retrieval.exclude` restores the default | [Retrieval](retrieval.md) |
| MCP write tools | on | `brainatlas config set readOnly true` leaves only the read tools; `false` restores writes | [Contracts](../contracts/) |
| Shell instead of MCP and hooks | off (default channel is MCP) | `brainatlas init --channel cli` or per agent `--channel claude-code=cli,kiro=mcp`; to change the channel of an installed agent later use `brainatlas agent set <agent> --channel mcp\|cli` | [CLI channel](cli-channel.md) |
| Add, remove or switch one agent | per `init --agents` | `brainatlas agent list` (shows detected agents); `brainatlas agent add <agent> [--channel mcp\|cli] [--plan]`; `brainatlas agent remove <agent> [--plan]` | [Agent setup](agents.md) |
| Folder, Git or Dropbox sync (Full, experimental) | off | Configured with `sync.transport`; see the guide before enabling | [Sync](sync.md) |
| Telemetry and secret filter | telemetry off and locked; secret filter on by default | Telemetry cannot be changed (`E_LOCKED_KEY`). The secret filter is locked on in Lite and Full; only the custom profile may set `safety.secretFilter false`, which lifts only write refusals while output redaction, path deny rules and sync scans stay on | [Security](../../SECURITY.md) |

To stop BrainAtlas completely, run `brainatlas uninstall` (the vault is kept).

## Capture mode

`capture` decides what BrainAtlas tells connected agents about saving to the knowledge base. `ask` (the default) tells them to ask before saving or updating knowledge. `auto` tells them to save verified, reusable findings without asking and then report what they saved. The key is optional and does not appear in existing configuration files: an absent key means `ask`, and nothing is migrated or rewritten. Invalid values are rejected by validation.

```sh
brainatlas config set capture auto
brainatlas config set capture ask
```

For MCP-channel agents, restart the MCP server after changing the key so the new initialize instructions are sent. For the Claude Code CLI channel, run `brainatlas agent refresh`; it rewrites the managed instruction block and skill with the selected text. The `ask` text is unchanged from earlier releases.

This setting is guidance only. BrainAtlas cannot enforce it, and the user's own agent instruction files (`CLAUDE.md`, `AGENTS.md`) keep precedence in the clients. The vault policy and other adapter files are not changed by this key.

## Doctor conformance

`brainatlas doctor` reports a `conformance` block:

```json
{
  "conformance": {
    "standardVersion": 1,
    "policyVersion": 2,
    "adaptersCurrent": { "claude-code": true },
    "semantic": "off",
    "minimumMet": { "claude-code": true }
  }
}
```

`policyVersion` comes from the managed block in the vault `AGENTS.md`. `adaptersCurrent` is true when the adapter plan has no changes. `minimumMet` checks each agent's capabilities against `capabilities.minimum`; write is required only when the minimum asks for it and the device is not `readOnly`.

`doctor` also returns the effective `capture` mode. When it is `auto`, the warnings include `capture is auto: agents are told to save verified findings without asking.`; `ask` adds no warning.

Conformance warnings never change `ok`. They cover a missing or invalid standard, a newer standard version, device values that the standard overrides, out-of-date adapter files and agents that miss the vault minimum.

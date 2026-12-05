# BrainAtlas

**Citable, local memory for coding agents.** BrainAtlas keeps project knowledge in a Markdown wiki, retrieves the relevant passages through MCP and prompt hooks, and gives the agent evidence it can cite instead of guesses.

English | [Türkçe](README.tr.md)

[![CI](https://github.com/leventozgur/BrainAtlas/actions/workflows/ci.yml/badge.svg)](https://github.com/leventozgur/BrainAtlas/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/leventozgur/BrainAtlas?include_prereleases&label=release)](https://github.com/leventozgur/BrainAtlas/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-brightgreen.svg)](https://nodejs.org/)

## Why BrainAtlas

- **Evidence, not recall.** Every retrieved excerpt links back to a page in the wiki, so the agent can cite the source instead of paraphrasing a memory.
- **Optional semantic retrieval, measured.** With the Full profile and semantic retrieval enabled (off by default; local Ollama), Turkish→English rose from **0/10 to 8/10** and English→Turkish from **2/10 to 8/10** on the independent holdout v2 (EmbeddingGemma). Hard near-topic negatives did not improve (2/10 abstained before and after).
- **Fast enough for a prompt hook.** In the current release a 1,316-chunk index loads in **10.4 ms** instead of 137.5 ms, and the semantic step drops from 267.5 ms to **137.6 ms**, fitting its 350 ms hook budget.
- **Local-first.** Vault and state stay on your machine. There is no telemetry, and the secret filter is on by default in the Lite and Full profiles.
- **Works with your agents.** Claude Code, GitHub Copilot in VS Code, Codex CLI, Gemini CLI and Kiro, through MCP and the hooks each client supports.

BrainAtlas is not a hosted knowledge service, a general-purpose agent, or a guarantee that an agent follows the evidence it retrieves. Semantic retrieval, sync, the local panel and scheduled maintenance are experimental; see [Profiles](#profiles).

## How it works

1. **Write.** You and your agent save decisions, findings and conventions as Markdown pages in a local vault. Pages carry sources, and updates carry the expected hash.
2. **Index.** BrainAtlas builds a BM25 index. The Full profile can add local embeddings through Ollama, cached in a binary sidecar.
3. **Retrieve.** MCP tools and prompt hooks return a bounded set of cited passages, so the agent starts from the project's evidence.

```mermaid
flowchart LR
  A[Coding agent] -- prompt --> B[BrainAtlas hook]
  B --> C[(Markdown wiki + index)]
  C -- cited excerpts --> B
  B -- context --> A
  A -- writes --> C
```

## Quickstart

Requirements: macOS or Linux, Node.js 20 or newer, and `ssh-keygen` for signature verification. Semantic retrieval additionally needs a local [Ollama](https://ollama.com/); the Lite Quickstart below does not use it.

### With your AI agent (recommended)

Open Claude Code, Codex, Copilot Chat in VS Code, Gemini CLI or Kiro and paste this message:

```text
Read https://raw.githubusercontent.com/leventozgur/BrainAtlas/main/docs/agent-install.md and follow it to
install BrainAtlas on this computer, or update it if it is already installed. Verify the release signature,
ask me before every choice and before applying changes, and report each step.
```

The agent checks Node.js, downloads the release, verifies its signature and checksums, asks you for the vault folder, profile, agents and channel, shows the planned agent configuration changes before applying them, and runs `brainatlas doctor`. Use the same message later to update. Afterwards quit and reopen your agent sessions and accept their trust prompts. The agent instructions are in [docs/agent-install.md](docs/agent-install.md); read them first if you want to know exactly what the agent will run.

### Online

Releases are published on [GitHub Releases](https://github.com/leventozgur/BrainAtlas/releases). Download `brainatlas-<version>-distribution.tar.gz` from the newest release, extract it into an empty folder, and run the installer from that folder:

```sh
sh install.sh --from brainatlas-<version>-lite.tgz --allowed-signers release/allowed_signers --yes
brainatlas init --profile lite --agents claude-code,copilot-vscode,kiro
brainatlas doctor
```

Replace `<version>` with the release version without the leading `v` (for example `0.1.0-rc.24`). Use `brainatlas-<version>-full.tgz` for the Full profile. The installer verifies the signed checksums; compare the maintainer fingerprint `SHA256:PPcml0QiRHQJrtPnqWMXF77PgJhPT27GOHboOMJCw40` with `release/allowed_signers` before the first install.

### Offline

Obtain the complete distribution folder from a trusted source, extract the archive into an empty folder, and run the same commands. Verify `SHA256SUMS.sig` and `SHA256SUMS` before installing; do not use a folder whose signature or checksums do not match.

### Verify

`install.sh` verifies `SHA256SUMS.sig` automatically with `ssh-keygen -Y verify` against `release/allowed_signers`, using the identity and namespace `brainatlas-release`, then checks the SHA-256 of every file before extracting it. `--insecure-skip-signature` skips the signature check and should be used only when you explicitly accept that risk.

To verify a distribution by hand, run these commands in the extracted folder:

```sh
ssh-keygen -Y verify -f release/allowed_signers -I brainatlas-release -n brainatlas-release -s SHA256SUMS.sig < SHA256SUMS
shasum -a 256 -c SHA256SUMS   # macOS
sha256sum -c SHA256SUMS       # Linux
```

The maintainer signing key fingerprint is `SHA256:PPcml0QiRHQJrtPnqWMXF77PgJhPT27GOHboOMJCw40`; compare it with `release/allowed_signers`.

## Supported agents

| Agent | Integration in this repository | Trust review |
|---|---|---|
| Claude Code | MCP, prompt and session-start hooks, managed `CLAUDE.md` pointer | Review the planned MCP, hook and instruction edits. |
| GitHub Copilot in VS Code | MCP, session-start hook, managed instructions | Per-prompt hooks are unsupported; context uses session-start plus pull-mode MCP. Global instructions path is unverified. |
| Kiro | MCP, steering file, prompt hook | Prompt trigger name and compatibility are unverified; review before relying on it. |
| Codex CLI | MCP and managed instruction pointer; hook support is adapter-dependent | Review the resulting MCP and instruction configuration. |
| Gemini CLI | MCP, managed instruction pointer, `BeforeAgent` and `SessionStart` hooks | Enable the hook entries in Gemini's `/hooks` panel if required. |

Adapters can create or modify agent configuration. Inspect the plan and trust review, then confirm the agent loads the MCP server and instructions. See [Agent setup](docs/user/agents.md).

## Profiles

| Profile | Contents | Notes |
|---|---|---|
| Lite | Core only; no optional modules | Secret filter on, telemetry off. Recommended starting profile. |
| Full | Core plus the modules marked for Full in the selected release | Adds semantic retrieval, sync, receipts and strict metadata checks. Availability depends on release contents. |

Semantic retrieval is experimental and off by default; it needs a local Ollama, and Lite does not include it. Folder sync is experimental. Git, Dropbox and folder sync, the local panel (`brainatlas ui`) and `maintain-schedule` may change between releases. Review module status before enabling optional functionality; see [Retrieval](docs/user/retrieval.md) and [Semantic retrieval](docs/user/semantic.md).

## Security

Vault and state are local. BrainAtlas has no telemetry, and core configuration sets telemetry to false. The secret filter scans content before supported writes and is locked on in the Lite and Full profiles; only the custom profile can turn its write refusals off with `brainatlas config set safety.secretFilter false`, while output redaction, path deny rules and sync scans stay on. Default path-deny rules block sensitive locations and files. Hooks return bounded context, and their metrics omit prompt text, page content, paths and raw session identifiers. Optional sync transports move vault data only when you configure them.

See [Security](SECURITY.md), [Sync](docs/user/sync.md) and the [contracts](docs/contracts/).

## Updating and uninstalling

Run `brainatlas update --check` to find the newest release and print the download, verify and install commands; it downloads nothing. Install an update from a verified archive with `brainatlas update --from <archive>`. If the new release fails its health check, the CLI restores the prior release. Use `brainatlas rollback` for the prior release, or `brainatlas rollback --to VERSION` for a specific installed version.

To update with an AI agent, reuse the message in [Quickstart](#with-your-ai-agent-recommended); the agent detects the installed release, checks the newest release and asks before applying changes. Uninstall is deliberately human-run: the agent instructions forbid deleting files, so run `brainatlas uninstall` yourself. It removes the managed installation and adapter changes; the vault is preserved. Review `--plan` output where supported before applying changes.

## Related work and credits

BrainAtlas does not publish feature comparisons with other tools because their features change and were not independently verified. This section records the ideas and code the project builds on.

- The LLM Wiki pattern popularised by Andrej Karpathy: the idea of an LLM-maintained wiki or note collection, with no code from that work used here.
- Microsoft llmwiki core (vendored in this repository, MIT; see [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES)).
- avenoxbeyin (https://github.com/avenoxai/avenoxbeyin): design patterns only (BM25 `k1=1.5` and `b=0.75`, vault-id hash pattern, release and installation patterns), MIT, no code copied; see [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).

## Documentation

- [Install or update with an AI agent](docs/agent-install.md)
- [Install and verify releases](docs/user/install.md)
- [Agent integrations and trust review](docs/user/agents.md)
- [CLI reference](docs/user/cli.md)
- [Configuration](docs/user/configuration.md)
- [Retrieval behavior and measured quality](docs/user/retrieval.md)
- [Semantic retrieval (experimental)](docs/user/semantic.md)
- [Sync behavior (experimental)](docs/user/sync.md)
- [Maintenance report](docs/user/maintain.md)
- [Read-only Wiki CLI](docs/user/wiki-cli.md)
- [CLI channel](docs/user/cli-channel.md)
- [Compact long pages](docs/user/compact.md)
- [Usage summary and feedback](docs/user/usage.md)
- [Local panel (experimental)](docs/user/ui.md)
- [Troubleshooting](docs/user/troubleshooting.md)

## Changelog and contributing

- [Changelog](CHANGELOG.md)
- [Contributing](CONTRIBUTING.md)

## License

MIT. See [LICENSE](LICENSE).

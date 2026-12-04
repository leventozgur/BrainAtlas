# Troubleshooting

Start with:

```sh
brainatlas doctor
brainatlas status
brainatlas status --summary
```

`status --summary` (add `--json` for scripts) prints one read-only table: version, profile, modules, per-agent channels, hook mode, semantic state, last sync, OKF counts and `maintain` findings. `wiki lint`, `okf check` and `maintain` apply different rules, so a clean `wiki lint` does not mean the other two are clean; the summary lists them side by side. The OKF line uses the core rules; `okf check` also applies the strict module rules when installed.

`doctor` reports whether the current release and configured adapter checks pass. It does not prove that every agent version loads its configuration or permits hooks. Both `doctor` and plain `status` report `capabilities` for every configured agent (`channel`, `read`, `write`, `inject`), `hookActivity` with the last hook time per agent, and `orphanState` for state directories that belong to no configured vault. It also lists `permissions`: `loose-permissions` findings (relative path, kind, current mode, expected `0600` or `0700`) for BrainAtlas state, install backups and adapter backups that other users can read; `brainatlas standard migrate --apply` tightens them (not checked on Windows). When Kiro is configured, `doctor` probes `kiro-cli --version` (offline, 3 second limit) and, on 2.x or when the version cannot be read, lists `kiro-hook-unsupported` in `hookLimitations` and as a warning: automatic prompt retrieval through the Kiro hook is not supported on kiro-cli 2.x, the MCP tools still work. It is not reported on 3.x and never changes `ok`. `doctor` also plans the vault policy refresh: an out-of-date `AGENTS.md`/`CLAUDE.md` block warns `<file>: the managed policy is out of date; run brainatlas agent refresh.`, and stale paths, tool names, commands or removed `ba.mjs`/`checkpoint.mjs` references in the user text are listed as warnings. These warnings never change `ok`.

### Old MCP servers keep running after an update

An agent session starts one `brainatlas mcp` process and keeps it until the session ends, so after `brainatlas update` it still runs the old release. An old server can behave like the old release, for example write the legacy root caches (`state/retrieval-index.json`, `state/semantic/`) that `standard migrate` removed. Each server records `{pid, version, release, startedAt}` (no content) in `<state>/servers/<pid>.json` (`0600`, directory `0700`) and removes it when it exits cleanly.

`doctor`, `status` and `update` count the live servers whose release differs from the installed `current` release and report them as `stale-mcp-server` (in the `staleServers` array and as a warning, never changing `ok`): restart the agent sessions that use BrainAtlas. Entries for dead processes, or for a pid that a newer process reuses (the process start time is later than `startedAt`), are ignored; the server start and `update` delete them, `doctor` stays read-only. A server killed with `SIGKILL` leaves an entry that is ignored once its pid is gone.

A server that finds a different release installed refuses write tools with `E_STALE_SERVER` ("BrainAtlas was updated; restart this agent session. Tell the user: "BrainAtlas was updated. Please close and reopen this agent window so saving to the vault works again.""); read tools keep working, and its background semantic updates stop. It reads the `current` link at most every two seconds. A server started from a source checkout, or when no release is installed, never refuses.

| Code | Meaning |
| --- | --- |
| `E_STALE_SERVER` | the MCP server runs an older release than the installed one; restart the agent session: tell the user to close and reopen this agent window |
| `release-prune-skipped-unknown-server` | `update` (and `update --plan`) did not prune old release folders because a running MCP server does not report its release; restart the agent sessions and update again |

Doctor warnings never change `ok`. A configured agent without a write path warns `<agent> has no write path (channel <channel>); run brainatlas agent refresh <agent>.` unless the configuration is read-only. An installed hook that never ran warns `<agent> hook is installed but has never run.`, and one older than seven days warns `<agent> hook last ran <N> days ago.` A state directory under the state root that does not match the configured vault is listed and warned about; nothing is deleted automatically.

| Symptom | Check |
|---|---|
| `brainatlas` command not found | Confirm the install's `~/.local/bin` is on `PATH`; run the installed shim by its full path if needed. |
| Node version error | Use Node.js 20 or newer. |
| Signature verification fails | Confirm archive, checksum/signature files, and allowed-signers file are from the same trusted release. Do not bypass verification unless accepting that risk. |
| Agent does not see BrainAtlas | Review adapter files, restart/reload the agent, verify workspace trust and MCP startup, then run `brainatlas doctor`. |
| Copilot context is missing | Copilot adapter uses session-start and pull-mode MCP, not per-prompt hooks. Verify the MCP server and organization policy. Global instruction location remains unverified. |
| Kiro hook does not run | Unsupported in 0.1.0 on kiro-cli 2.x: the hook never fires there, and where 2.x reads hooks could not be verified (the adapter writes the v3 location `.kiro/hooks/brainatlas.json`). The MCP tools work; use them. `doctor` warns `kiro-hook-unsupported` on 2.x or an unknown version. |
| Update health check fails | Installer/update should retain or restore the prior release; run `brainatlas doctor`, then `brainatlas rollback` if needed. |
| Sync reports conflicts or pending deletes | Inspect conflict copies and pending-delete status; explicitly review and approve deletions before they propagate. |
| A write is refused by the safety filter | Review the page for secret-like content and sensitive paths. To accept a known false positive, use `brainatlas safety allow <path>`. In the custom profile you can also turn off content refusals with `brainatlas config set safety.secretFilter false` (path deny rules still apply). With `safety.secretFilter: false` secret-like pages can be written locally, but sync still refuses them, and `brainatlas sync status` shows them as PENDING with `refusedFiles` until fixed. Error output does not reveal matched values. The allow list applies to MCP and CLI writes and to sync alike. |

| Ollama is missing | Install it using the official download, then run `brainatlas semanticSetup`. |
| Ollama server is stopped | Start it with `ollama serve`, then run `brainatlas semanticSetup`. |
| Semantic model is missing | Run `brainatlas semanticSetup` and approve the download. |
| Semantic index is stale | Run `brainatlas semanticIndex` and check `brainatlas semanticStatus`. |


### Unexpected errors (`E_MCP_OPERATION`)

`E_MCP_OPERATION: operation failed (cause: ENOENT, syscall: open, path: templates/pages/concept.md).` names what failed without exposing content: the system error code, the call, and a path relative to the vault, the installed release or `state/` (omitted when it is elsewhere). `--json` output and `standard migrate` reports carry the same data as `cause`. Every such error is also appended to `errors.log` in the BrainAtlas state directory (`0600`, rotated to `errors.log.1` above 256 KiB); attach its last lines to a bug report. Set `BRAINATLAS_DEBUG=1` to print the same record to stderr as well.

## Slow or interrupted semantic indexing

- **Indexing takes a long time:** Run `brainatlas semanticSetup --dry-run` to see the pending chunk count. Run setup while the machine is idle; duration depends on the hardware. Increase `semantic.indexTimeoutMs` if individual requests time out.
- **Indexing stopped partway through:** Run `brainatlas semanticSetup --yes` again to resume saved chunks. Check `partialChunks` with `brainatlas semanticStatus`.
- **Another indexing operation is running:** Wait for it to finish before running `brainatlas semanticIndex` again. An abandoned lock is recovered automatically.

## Where are my backups

BrainAtlas backups of agent files live under `<dataDir>/install-backups/<adapter>/` (the path relative to HOME plus `.<UTC stamp>`), and vault policy backups under `<vault>/.brainatlas/backups/<stamp>/`. Older releases left `<file>.bak.<stamp>` next to the edited file. `brainatlas standard migrate --prune-backups` lists and removes all but the newest 3 per file; it never touches names that do not match BrainAtlas stamps. `brainatlas uninstall` leaves `install-backups/<adapter>/` in place and prints `keptBackups` with the folder (relative to HOME) and a hint to delete it by hand; the vault and its `.brainatlas/backups` are preserved as before.

# Install and verify

BrainAtlas requires Node.js 20 or newer. The release installer supports macOS and Linux and requires `ssh-keygen` for signature verification.

## Build a distribution folder

From a BrainAtlas checkout, create a self-contained distribution folder. It contains Lite and Full archives, the installer, a `release/` install kit and checksums:

```sh
node release/build-release.mjs --version <v> --out <dir>
```

The output includes `brainatlas-<v>-lite.tgz`, `brainatlas-<v>-full.tgz`, `install.sh`, `release/`, and `SHA256SUMS`. Sign the checksum list with the release signing key:

```sh
ssh-keygen -Y sign -n brainatlas-release -f <private-key> SHA256SUMS
```

This creates `SHA256SUMS.sig`. Distribute the complete folder, including `release/allowed_signers`, to the installation host. Do not publish a signing private key. See [Release signing key](release-signing.md) for backup, loss, rotation and compromise procedures.

## Online acquisition

Releases are published on GitHub Releases: https://github.com/leventozgur/BrainAtlas/releases. GitHub Release assets cannot preserve subdirectories. Download `brainatlas-<v>-distribution.tar.gz`, extract it into an empty directory, and run the installer there. The individual release files contain the same content, but must be arranged with the original directory structure. Verify the maintainer key fingerprint `SHA256:PPcml0QiRHQJrtPnqWMXF77PgJhPT27GOHboOMJCw40` against `release/allowed_signers` before the first install.

## Install from the distribution folder

Run the installer while in the copied distribution folder. No other checkout is needed:

```sh
sh install.sh --from brainatlas-<v>-lite.tgz --allowed-signers release/allowed_signers --yes
brainatlas doctor
```

To select a vault during installation, add `--vault PATH`. The installer verifies the signed checksums and archive before extraction. Installation directories reached through symlinks that resolve outside `HOME` are rejected by default; use `--allow-symlinked-root` only when that layout is intentional.

Replace `<v>` with the actual version. Run `brainatlas doctor` to check installation and configured adapters. Doctor module-health rows are warnings and do not make overall `ok:false`.

## Manage releases

- Check for the newest release: `brainatlas update --check`. It sends one request to the GitHub releases API (`https://api.github.com/repos/leventozgur/BrainAtlas/releases`) only when you run it, and prints the commands to download, verify and install that release. It downloads and installs nothing. `--pre` also considers pre-releases; a pre-release installation considers them automatically. Before trusting the archive's `release/allowed_signers`, check that the maintainer key fingerprint is `SHA256:PPcml0QiRHQJrtPnqWMXF77PgJhPT27GOHboOMJCw40`. Set `BRAINATLAS_OFFLINE=1` to opt out of the request.
- Update from a verified archive: `brainatlas update --from <archive> [--allowed-signers <file>]`.
- Check an archive: `brainatlas update --check --from <archive> [--allowed-signers <file>]`.
- Old releases are pruned after each successful update. The newest `keepReleases` releases (default 2, by install time) are kept, plus the current release, the rollback target and any release a running MCP server still uses; `brainatlas update --from <archive> --plan` lists what would be pruned and the update result lists `prunedReleases` and `keptInUse`. Set `brainatlas config set keepReleases 0` to never prune (any other value must be at least 2). A folder that cannot be removed is reported as a warning and never fails the update; `doctor` warns with `release-accumulation` when more than `keepReleases` + 1 folders are installed.
- Roll back to the prior release: `brainatlas rollback`; choose a specific installed version with `brainatlas rollback --to <version>`. A pruned version is no longer installed and `--to` it fails with `E_RELEASE_MISSING`.
- Preview supported operations with `--plan`.
- Uninstall with `brainatlas uninstall`. The configured vault is preserved.

See [Agent setup](agents.md) for adapter configuration and trust review.

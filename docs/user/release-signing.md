# Release signing key

BrainAtlas releases are signed by one SSH signing identity, `brainatlas-release`. This page covers backup, loss, rotation and compromise of that key. The private key stays with the maintainers; the public trust material is the `release/allowed_signers` file shipped in every distribution kit.

## Where the key is used

`release/sign.mjs` signs the checksum list with `ssh-keygen -Y sign`:

```sh
ssh-keygen -Y sign -f <private-key> -n brainatlas-release SHA256SUMS
```

This writes `SHA256SUMS.sig`. In a distribution kit, `install.sh` verifies the signed `SHA256SUMS` before it runs the packaged helper, and `release/install-kit.mjs` verifies the archive checksum, the signature and the manifest:

```sh
ssh-keygen -Y verify -f <allowed-signers> -I brainatlas-release -n brainatlas-release -s SHA256SUMS.sig < SHA256SUMS
```

Outside kit mode (when `SHA256SUMS` does not list `install.sh`), `install.sh` does not verify a signature itself; only `release/install-kit.mjs` verifies the archive signature.

- The trust root is `release/allowed_signers`, in ssh-keygen allowed-signers format. It ships inside the kit.
- An installer can use another file with `--allowed-signers <file>` or `BRAINATLAS_ALLOWED_SIGNERS=<file>`.
- The kit verifies itself unless the host pins its own signers file. The default `release/allowed_signers` is part of the same kit as the signature, so it proves that the kit is internally consistent, not who produced it. For real protection, keep a trusted copy outside the kit and pass it with `--allowed-signers <file>` or set `BRAINATLAS_ALLOWED_SIGNERS=<file>` before installing; this pinned-file process is the recommended setup. With a pinned file, a kit signed by an unknown key fails with `E_SIGNATURE_INVALID`. A host that does not pin a file only gains that protection by comparing the fingerprint out of band; see the verification checklist.
- The line in `release/allowed_signers` for the release key sets `namespaces="brainatlas-release"`. `ssh-keygen -Y verify` is invoked with `-I brainatlas-release -n brainatlas-release`; a signature for another identity or namespace fails with `E_SIGNATURE_INVALID`. `allowed_signers` accepts several key lines, and `ssh-keygen -Y verify` accepts a signature if any line matches the requested identity and namespace. The repository does not check or cap the number of lines.
- The private key is never part of a kit. Only the public lines in `allowed_signers` are distributed.

## Backup

- Keep the private key offline. Make at least two backups on separate media, encrypted at rest, and store them in physically separate places.
- Never put the key, or an unencrypted copy of it, in the repository, a vault or wiki, a synced folder, a chat, or an issue tracker. This is a recommendation; the code cannot see where a key is stored.
- Verify a backup by signing a throwaway file and verifying the signature against the release trust file:

```sh
ssh-keygen -Y sign -f <backup-key> -n brainatlas-release /tmp/throwaway.txt
ssh-keygen -Y verify -f release/allowed_signers -I brainatlas-release -n brainatlas-release -s /tmp/throwaway.txt.sig < /tmp/throwaway.txt
```

A successful verification means the backup key matches a public key already trusted in `allowed_signers`. Delete the throwaway files afterwards.

## If the key is lost

- Existing installations keep working. Verification only needs the public lines in the kit's `release/allowed_signers`, so already-shipped releases still verify and installed versions do not need the private key.
- No new release can be signed with the old identity.
- Hosts that pin their own `allowed_signers` file reject a new kit signed by a different key with `E_SIGNATURE_INVALID` until that pinned file trusts the new key. Hosts that use the kit's own file verify any self-consistent kit; their protection comes from the fingerprint comparison out of band.
- Recover as follows:
  1. Generate a new key pair with `ssh-keygen -t ed25519`.
  2. Publish the new public key and its fingerprint, for example with `ssh-keygen -lf <new-public-key>`, through a channel installers already trust.
  3. Add the new public key line to `release/allowed_signers` and build a new kit that carries it and is signed with the new key.
  4. Tell installers to obtain the new kit and the fingerprint out of band before installing. Hosts that pin a file must also update that pinned file from the new public key line, or replace it with the checked kit file. This is a process requirement; the installer only checks the file it is given.

## Rotation

The goal of this sequence is to move hosts that pin their own `allowed_signers` file to a new key without breaking verification. Hosts that use the kit's own file do not need the transition: every kit verifies itself, and the out-of-band fingerprint comparison is what anchors trust.

- Add the new public key line to `release/allowed_signers` next to the old line. Because `allowed_signers` supports several lines, both keys are now trusted by that file.
- While the old key is still available, build and distribute one transitional kit signed with the old key that contains both lines. A host that pins a file containing only the old key still verifies this kit because it is signed with the old key. After checking the fingerprints out of band, copy the new line into the pinned file, or replace the pinned file with the kit's checked file.
- Sign later releases with the new key. Hosts that still pin a file containing only the old key reject them with `E_SIGNATURE_INVALID` until they update.
- After all hosts that pin have updated, remove the old line from `release/allowed_signers` and publish a kit signed with the new key only.

## Compromise

- Stop distributing releases signed with the compromised key.
- Generate a new key pair.
- Remove the compromised public key line from `release/allowed_signers`. `ssh-keygen -Y verify` accepts a release if any line matches, so a line that stays in the file still trusts the compromised key.
- Re-sign the current release's `SHA256SUMS` with the new key and ship a kit containing the updated `allowed_signers`.
- Announce the new fingerprint through a channel installers already trust and tell them to verify it before installing. Hosts that pin a file must replace or update that file out of band as soon as possible; until then, their pinned file can still accept releases signed with the compromised key.

## Verification checklist

- Print the fingerprint of the trusted file. `allowed_signers` lines start with a principal and may contain options and a trailing comment, so extract the key type and key blob into a temporary public-key file first:

  ```sh
  awk '!/^#/ { for (i = 1; i <= NF; i++) if ($i ~ /^(ssh-|ecdsa-|sk-)/) { print $i, $(i + 1); break } }' release/allowed_signers > /tmp/signer.pub
  ssh-keygen -lf /tmp/signer.pub
  ```

  This prints one fingerprint per key line and tolerates trailing comments. Delete `/tmp/signer.pub` afterwards.
- Compare each printed fingerprint with the maintainer fingerprint published with the release, as in [Install and verify](install.md). A mismatch is a failed verification.
- Check that the verify step uses `-I brainatlas-release` and `-n brainatlas-release`.
- Check that `release/allowed_signers` contains only the keys you expect, especially after a rotation or a compromise.
- A rejected signature is reported as `E_SIGNATURE_INVALID`. Do not bypass it with `BRAINATLAS_INSECURE_SKIP_SIGNATURE=1` or `--insecure-skip-signature` on a real installation.

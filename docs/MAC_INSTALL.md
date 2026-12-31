# CoBun for Mac

CoBun 3.6.0 ships as one Apple silicon disk image for macOS 26 or newer. Downloads are listed on [GitHub](https://github.com/CoBun-Oven/CoBun/releases) and [CNB](https://cnb.cool/CoBun-Oven/CoBun/-/releases). Check the SHA-256 checksum before opening the image. This build has no Apple notarization and macOS may block it.

## Install or migrate

1. Finish any running tasks and quit CoBun. Keep your profile, projects and command-line tools.
2. Open the `macOS-arm64.dmg` and drag CoBun onto Applications. Choose **Replace** if prompted. Eject the disk and open the installed copy.
3. Alternatively, open CoBun inside the image and confirm **Install and Open** or **Replace and Open**. Check the displayed destination. The installer prefers `/Applications`, uses an existing per-user installation or falls back to `~/Applications` for a new install without system write access. Leave **Eject disk when done** selected to request automatic ejection. If the Mac only offers drag installation, use step 2.

For 1.x, use the manual replacement above. Older versions can stall while quitting for an update. If the app is still stuck after several minutes, save work if possible, check that tasks have stopped, then force quit only CoBun. Unsaved work may be lost. Reopen the installed copy to check its version before replacing it. Keep your chat and project folders. Keep a single copy in `/Applications` if you already have a system CLI pointing there. On a fresh install choose **CoBun → Install Command Line Tool…** to add `~/.local/bin/cobun`. This leaves your shell configuration and existing commands alone.

## Later updates

Choose **CoBun → Check for Updates…**. Automatic downloads are optional. The updater compares signed catalogs, measures GitHub and CNB and can resume across both. After a successful in-app update it retains one image in the user cache. When the next release includes a block map, it reuses matching bytes, downloads missing ranges and verifies the whole image. An absent cache triggers a full download. If reconstruction fails verification, the updater retries from scratch.

Finish tasks before choosing **Restart and update**. CoBun checks image integrity, bundle identity, architecture and code signature before quitting. It switches bundles on the same volume. If the new workspace fails to connect, the updater attempts to restore and reopen the previous app. The manual **Replace and Open** flow restores the old copy if macOS rejects the launch request.

On a permission or verification error, check write access and retry with a verified image. Keep any hidden `.CoBun-update-*` or `.CoBun-install-*` folder beside the app until you verify the new copy works. It may contain your previous app. Your chats and settings live outside the application.

## Build and verify

Use the official Node.js 26.15.0 macOS arm64 distribution, Rust 1.100.1 via rustup, Xcode tools with the macOS 26 SDK or newer, Python 3.14 or 3.15, and a verified CLI archive from the same revision.

```sh
python3 -m venv output/dmg-tools
source output/dmg-tools/bin/activate
python -m pip install --require-hashes -r scripts/testing/dmg-requirements.txt
node scripts/build-cobun-installer.mjs path/to/cobun.tgz
```

The Mac workflow mounts the image privately, checks the installed CLI and workspace, and exercises clean installation, replacement and recovery. Stable candidates also test an in-app restart with a disposable signing key in a separate test copy. That key never enters the candidate.

### Developer ID distribution

For an authorized release, use a Mac with the Developer ID Application certificate and a stored notarytool keychain profile. Set `COBUN_MAC_IDENTITY` to the full identity and `COBUN_NOTARY_PROFILE` to the profile name. Run `node scripts/build-cobun-installer.mjs <verified-cli.tgz> <empty-output-directory> --notarize` only when ready to submit to Apple. The build signs nested executables, validates the app ticket before packaging, and verifies the signed disk image and its ticket. Stop on any error and discard the failed output. Compute checksums and update metadata only after successful stapling.

Without that explicit flag the build is a local rehearsal. It does not submit to Apple. For upgrade testing, keep a copy of the previous app and use a disposable profile. Check history, settings, cancelled installation and failed launch recovery before distribution.

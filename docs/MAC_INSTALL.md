# CoBun for Mac

The DMG is a test build until the next Mac release. The published 1.1.1 downloads still use PKG.

## Install or migrate

1. Finish running tasks and quit CoBun. Keep your profile, CLI, and project folders.
2. Open the image for your chip and drag CoBun onto Applications. Choose Replace if prompted. For a per-user installation, use `~/Applications` and keep a single copy. The legacy system CLI expects `/Applications/CoBun.app`.
3. Eject the image and open CoBun from Applications. Confirm your previous conversations and projects appear.

The old PKG updater needs this one manual migration. A fresh installation leaves the system CLI directory unchanged. To opt in, choose **CoBun → Install Command Line Tool…** and run `~/.local/bin/cobun --version`. The menu does not edit your shell configuration or overwrite an existing command.

## Later updates

The app checks signed release metadata and can resume downloads across GitHub and CNB. Automatic downloads are optional. Restart after tasks have finished. The app checks the downloaded image, bundle identity, architecture and code signature before quitting. The updater swaps app directories on the same volume and waits for the new local workspace to connect. If startup fails, it attempts to restore and reopen the previous app.

If verification or write access fails, the running copy stays in place. Retry or download the appropriate image manually. After an interrupted switch, keep any hidden `.CoBun-update-*` folder next to the app until you verify that the new version works. A backup in this folder may be the previous application. User data lives outside the bundle. The disk image does not supply Apple notarization.

## Build and verify

Use a Mac with a standalone Node.js 24 distribution, Xcode command line tools, Rust 1.91.1, Python 3 and a verified CLI tarball built from the same revision.

```sh
python3 -m venv output/dmg-tools
source output/dmg-tools/bin/activate
python -m pip install --require-hashes -r scripts/testing/dmg-requirements.txt
node scripts/build-cobun-installer.mjs path/to/cobun.tgz
```

The Mac workflow builds each architecture separately, mounts the image in a private directory and checks the CLI, workspace, legacy upgrade and failure recovery. Stable candidates additionally exercise an in-app restart using a disposable signing key in a test copy of the old app. This key is never added to the candidate.

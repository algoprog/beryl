# Making a version

1. Write what changed at the top of `CHANGELOG.md`: a heading like `## 1.6.0 · 3 March 2027`, a sentence, and a list. This part is what people read on the releases page.
2. Set the version: `cd app && npm version 1.6.0 --no-git-tag-version`. After a change to the extension, its own version in `extension/manifest.json` has to go up as well.
3. Push to `main`, and run [Desktop apps](../.github/workflows/desktop.yml) there by hand. It builds and tries the apps without publishing them, and what it compiles is used again in the next step. The apps are kept with the run for two days: take one and look at it.
4. `git tag v1.6.0 && git push origin v1.6.0`. The same runs once more. When all of it has passed, the version is published.

From then on every Beryl that is open fetches it within four hours and puts it in place when it is quit. A version can not be taken back from those who have it. If something is wrong with it, make a new one; an update never goes back to an older one.

## How the apps are made

`app/electron-builder.config.mjs` says what an app consists of and how it is signed, for every system; `app/bundle.mjs` lays out what goes in beside the app's own code. `scripts/package.sh` uses the same two for an app on your own Mac.

The Mac app is signed with a Developer ID, runs under Apple's hardened runtime, and is looked at by Apple (notarized), so that it opens on other Macs without a warning. The five secrets for this are explained at the top of the workflow. The Windows installer is not signed: the first time, Windows asks people to confirm it ("More info", then "Run anyway"). The Linux ones never are.

To sign on your own Mac, give the certificate as `CSC_LINK` (the `.p12`, base64-encoded) and `CSC_KEY_PASSWORD`, and for notarizing the three that begin with `APPLE_`.

## What has to stay as it is

- The app's name for the systems, `com.hydor.beryl`, and the Apple Developer team that signs it. macOS keeps under both what the person has allowed the app to do; Windows finds the version to replace by it.
- The names of the files, and `beryl.json` with what is in it: installed apps look for them, also old ones, and the links in the README lead to them.
- `key` in `extension/manifest.json`: the extension's id comes from it, and the app only answers that one.

## The page on GitHub

`README.md` is short on purpose: what Beryl does, where to get it, and what to know before. Everything else is in `docs/guide`, and `docs/README.md` lists it. When something new comes along, it goes into the guide, and into the README only if it is a reason to get Beryl.

The pictures are in `docs/pictures`. They show the app with a film drawn for them, without people, and are left out of the source inside the app (`app/bundle.mjs`). `share.jpg` is what other websites show for a link to this page. It is set by hand: Settings › General › Social preview.

## Trying a packed app

```sh
APP="$PWD/dist/Beryl.app/Contents/MacOS/Beryl" node tests/packed.mjs
COMMAND="$PWD/dist/Beryl.app/Contents/Resources/bin/beryl" node tests/command.mjs
ENGINE="$PWD/dist/Beryl.app/Contents/Resources/engine" node tests/locked.mjs
(cd app && npm run next -- --mac zip)
APP="$PWD/dist/Beryl.app/Contents/MacOS/Beryl" NEXT="$PWD/build/next" node tests/update.mjs
```

The first opens the app with a profile of its own and lets it play a short film with subtitles, improve it, convert it, find and download it from a small website, enhance a picture, and start each of its small programs. The second does the same work with the command `beryl`, also in a real terminal, and stops it in the middle. The third sees whether the engine for videos from web pages is locked in. The last one makes the same app once more as version 99.0.0, publishes it on a server of its own, and lets a copy of the app replace itself; then it does so with a version that does not start. GitHub does the same with every app it builds, and on Windows and Linux once more after installing it. Its Macs with Apple chips have no Neural Engine and only a small graphics chip, the other computers have none at all, so this says what works there, not how fast it is.

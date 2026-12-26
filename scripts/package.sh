#!/bin/zsh
# SPDX-License-Identifier: AGPL-3.0
# Makes Beryl.app for Apple silicon in dist/.   scripts/package.sh [--install]
#   --install also copies it to /Applications (and replaces an older one there).
# Its signature is a local one, for this Mac. The apps for other people are made by GitHub: see docs/releasing.md.
set -e; cd "${0:A:h}/.."; APP=dist/Beryl.app; engine/build.sh; export PATH=$(scripts/node.sh):$PATH; rm -rf dist/mac-arm64
cd app; [ node_modules/.package-lock.json -nt package-lock.json ] || npm ci --no-audit --no-fund; npm run -s pack -- --mac --arm64 >../build/pack.log 2>&1 || { tail -20 ../build/pack.log; exit 1; }; cd ..
rm -rf $APP; mv dist/mac-arm64/Beryl.app $APP; rm -rf dist/mac-arm64 dist/builder-{debug.yml,effective-config.yaml}(N); codesign --verify --deep --strict $APP; du -sh $APP
if [[ $1 == --install ]]; then T=/Applications/Beryl.app; ! pgrep -qf "$T/Contents/MacOS/" || { print -u2 "Quit Beryl first."; exit 1; }; rm -rf $T; ditto $APP $T; print "Installed: $T"; fi

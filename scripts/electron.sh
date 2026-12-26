#!/bin/zsh
# SPDX-License-Identifier: AGPL-3.0
# Fetches the Electron this app is built on, once and checked, and prints where its program is.
set -e; cd "${0:A:h}/.."; V=45.8.2; SUM=4b70082b29acbb746d1a0d4f20290ca7f988f2c07a29a2082b2b3b88bac79b1e; D=$PWD/build/electron-$V
if [ ! -d $D/Electron.app ]; then
  T=$(mktemp -d); trap "rm -rf $T" EXIT; print -u2 "Fetching Electron $V (about 110 MB)..."
  curl -fsSL -o $T/e.zip https://github.com/electron/electron/releases/download/v$V/electron-v$V-darwin-arm64.zip; echo "$SUM  $T/e.zip" | shasum -a 256 -c - >&2; mkdir -p build; rm -rf $D; mkdir $T/e; ditto -xk $T/e.zip $T/e; mv $T/e $D
fi
print $D/Electron.app/Contents/MacOS/Electron

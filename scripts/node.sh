#!/bin/zsh
# SPDX-License-Identifier: AGPL-3.0
# Prints the folder with a Node that is new enough to pack the app: the installed one, or else one that is fetched into build/, once and checked.
set -e; cd "${0:A:h}/.."; V=26.15.1 SUM=6c0bb15defe2f5ce840456c1fbb47a9e53a5783ae6a6da0014b73bb81f0d2d20; D=$PWD/build/node-$V
if n=$(command -v node) && [[ $($n -p 'parseInt(process.versions.node)') -ge 24 ]]; then print ${n:h}; exit; fi
if [ ! -x $D/bin/node ]; then
  T=$(mktemp -d); trap "rm -rf $T" EXIT; print -u2 "Fetching Node $V (about 30 MB)..."
  curl -fsSL -o $T/n.tar.xz https://nodejs.org/dist/v$V/node-v$V-darwin-arm64.tar.xz; echo "$SUM  $T/n.tar.xz" | shasum -a 256 -c - >&2; mkdir -p build $T/n; tar xJf $T/n.tar.xz -C $T/n --strip-components 1; rm -rf $D; mv $T/n $D
fi
print $D/bin

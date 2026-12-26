#!/bin/zsh
# SPDX-License-Identifier: AGPL-3.0
# Puts libass, which draws styled subtitles, into app/ui/jassub: the parts of the JASSUB package that the app uses.   scripts/jassub.sh
# They are in the source already, so this is only for taking a newer one (then change V and SUM: npm view jassub@VERSION dist.integrity).
set -e; cd "${0:A:h}/.."; V=2.5.39 SUM=3o0XAl7dw2MYgB7kOK8l+RsMYdB/HwCn9awWVT9QF8hz6swx5xS5xxl3jgFv6QPketVLbKnPIus3mr7Ql/a1aA==; T=app/ui/jassub
W=$(mktemp -d); trap "rm -rf $W" EXIT; curl -fsSL -o $W/p.tgz https://registry.npmjs.org/jassub/-/jassub-$V.tgz; [[ $(openssl dgst -sha512 -binary $W/p.tgz | openssl base64 -A) == $SUM ]] || { print -u2 "Not the file it should be."; exit 1; }
tar xzf $W/p.tgz -C $W; rm -rf $T; mkdir -p $T/renderers; D=$W/package/dist; cp $D/wasm/jassub-worker-modern.{js,wasm} $D/worker/color-conversions.js $T/; cp $D/worker/renderers/{webgl2-renderer,webgl-base,canvas-base}.js $T/renderers/
# changed: no references to source maps, and the ending that a browser needs in an import
for f in $T/*.js $T/renderers/*.js; do sed -i '' -e '/^\/\/# sourceMappingURL=/d' -e 's/\/\/# sourceMappingURL=.*$//' -e "s|'\.\./color-conversions'|'../color-conversions.js'|" $f; done; print "JASSUB $V is in $T"; ls -la $T $T/renderers

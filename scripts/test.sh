#!/bin/zsh
# SPDX-License-Identifier: AGPL-3.0
# Runs the tests with neutral clips made on the spot.   scripts/test.sh VIDEO [VIDEO2 VIDEO3]
#   VIDEO is any ordinary video of 10 s or more. Needs python3 with: pip install av opencv-python-headless numpy (PYTHON=... to choose one)
#   CLIPS=folder keeps the clips for the next time.  ONLY=engine,convert,cut,clean,photos,formats,seek,watch,queue,saving,folders,own,playlist,subtitles,making,redraw,stays,links,command,tv,remote,phone,browser runs a part (each takes up to 2 minutes).
#   making needs the models that make subtitles, redraw and stays that of FlashVSR, links and a part of command need yt-dlp (docs/building.md); without them these are left out. tv, remote and phone need the internet, for the page that a Chromecast shows.
#   browser and phone need Google Chrome (they start a hidden one of their own); for browser, Beryl must not be open.
#   APP=/Applications/Beryl.app/Contents/MacOS/Beryl tests a packaged app. Its engine leaves many of the neutral clips
#   alone (it takes them for faces), so put engine/dist-test/lada-engine into a copy of the app and sign that again for a full test.
set -e; setopt extendedglob; P=$ONLY; unset ONLY; R=${0:A:h}/..; cd $R; PY=${PYTHON:-python3}; [ -n "$1" ] || { sed -n 3,10p $0; exit 2; }; $PY -c "import av, cv2, numpy" 2>/dev/null || { print "python3 needs: pip install av opencv-python-headless numpy"; exit 2; }
B=engine/dist-test/built; if [ ! -f $B ] || [ -n "$(find engine/src engine/build.sh engine/resources engine/deps/lib -newer $B 2>/dev/null | head -1)" ]; then engine/build.sh --test; touch $B; fi # parts can run side by side: only what has changed is built
W=$(mktemp -d); trap "rm -rf $W" EXIT; C=${CLIPS:-$W/clips}; [ -f $C/many.mp4 ] || $PY tests/clips.py $C "$@"; [ -f $C/web.mp4 ] || $PY tests/clips.py $C "$@" --only web.mp4; F=$C/formats; E=$PWD/engine/dist-test
export LADA_ENGINE=$E ELECTRON=$(scripts/electron.sh); N() { ELECTRON_RUN_AS_NODE=1 $ELECTRON tests/$1.mjs "${@:2}" || print "BAD  tests/$1.mjs ${2:t} ended with $?"; }; want() { [[ -z $P || ,$P, == *,$1,* ]]; }; clips=($F/*~*.(json|yuv))
{
  if want engine; then $E/reader $clips || true; $E/feed $F/(f5994|hevc10|av1).mp4 $F/vp9.webm || true; for c in long fast60 many; do $E/lada-engine bench $C/$c.mp4 --seconds 8 2>/dev/null; done
    $E/lada-engine bench $C/main.mp4 --jumps 12 --ahead 4.6 2>/dev/null && print "ok   what is ready is said to the last picture" || print "BAD  what is ready is not said to the last picture"; fi # it reads 4.6 s, rests, and has to say that 2.5 s are ready
  if want convert; then $PY tests/check.py $E/lada-engine $C $W/out || true; $E/lada-engine convert $C/main.mp4 $W/main.mp4 2>/dev/null; $PY tests/check.py --quality $C/main.mp4 $W/main.mp4 $C/main_true.mp4; fi
  if want cut; then $PY tests/cut.py $E/lada-engine $C $W/cut || true; fi
  if want clean; then $PY tests/clean.py $E/lada-engine $C/main_true.mp4 $W/clean || true; N clean $W/clean; fi
  if want photos; then $PY tests/photos.py $E/lada-engine $C/main_true.mp4 $W/photos || true; N photos $W/photos; fi
  if want formats; then N drawing; N formats $clips; N player colour $F/(f5994|sd601|full|av1|h444|hevc10|hevc422|hdr10|hlg).mp4 $F/(vp9.webm|prores.mov|mjpeg.mov|hi10.mkv|h264.ts|wmv.wmv|mpeg4.avi); N player light $F/(hdr10|hlg).mp4; fi
  if want seek; then N player seek $F/f5994.mp4 $F/phone.mp4 $F/start.mp4 $F/rot90.mp4 $F/h264.ts $F/late.ts $F/wmv.wmv $F/ac3.mkv; fi
  if want watch; then N player jump $C/long.mp4 $C/fast60.mp4 $C/many.mp4; SECS=12 N player smooth $C/main.mp4 $C/long.mp4 $C/fast60.mp4 $C/many.mp4; fi
  if want queue; then N queue $F/f5994.mp4 $C/long.mp4 $F/h264.ts; fi
  if want saving; then N saving $C/main.mp4 $C/main_true.mp4; N joining $C/long.mp4; fi
  if want folders; then N folders; [ -f $C/own/tracks.mp4 ] || $PY tests/clips.py $C "$@" --only own; N folders $F/f5994.mp4 $C/own/tracks.mp4; fi
  if want own; then [ -f $C/own/tracks.mp4 ] || $PY tests/clips.py $C "$@" --only own; N own $C/own $C/long.mp4; fi
  if want playlist; then N playlist $F/rich.mkv; fi
  if want subtitles; then N subtitles $C/long.mp4; fi
  if want making; then [ -f $C/talk.mkv ] || $PY tests/clips.py $C "$@" --only talk.mkv; N making $C/talk.mkv; fi
  if want redraw; then [ -f $C/small.mp4 ] || $PY tests/clips.py $C "$@" --only small.mp4; N redraw $C/small.mp4 $C/long.mp4; fi
  if want stays; then m=${BERYL_MODELS:-$HOME/Library/Application Support/Beryl/models}/flashvsr-plus-turbo-8bit.safetensors; if [ -f $m ] && [ -f engine/dist/redraw/beryl-redraw ]; then $PY tests/stays.py engine/dist/lada-engine $m $C $W/stays || true; else print -- "-- What stays pixelated is not tested: FlashVSR or its model is not there"; fi; fi # with the real engine
  if want links; then [ -f $C/stream/list.m3u8 ] || $PY tests/clips.py $C "$@" --only stream; N links $C/long.mp4 $C/stream; fi
  if want command; then y=${BERYL_PROGRAM:-$HOME/Library/Application Support/Beryl/yt-dlp}; if [ -f $y/state.json ]; then BERYL_PROGRAM=$y PYTHON=$PY N command; else N command words,pictures,videos,terminal; fi; fi
  if want tv; then N tv $C/long.mp4; N tv $C/main.mp4 best $F/hdr10.mp4; fi
  if want remote; then for p in play set over best air; do N remote $C/long.mp4 $F/start.mp4 $p; done; [ -f $C/stream/list.m3u8 ] || $PY tests/clips.py $C "$@" --only stream; N remote $C/stream/list.m3u8 '' web; [ -f $C/talk.mkv ] || $PY tests/clips.py $C "$@" --only talk.mkv; N remote $C/talk.mkv '' made; fi
  if want phone; then for p in lock,server remote away back links tv; do N phone $C/long.mp4 $p; done; fi
  if want browser; then N browser $C/main.mp4 $C/web.mp4; N picture $C/long.mp4; N offer $C/long.mp4; fi
} 2>&1 | grep -v "^objc" | tee $W/log; print; if grep -E "^(BAD|error)|page errors" $W/log; then print "Not all is well."; exit 1; else print "All is well: $(grep -c '^ok' $W/log) checks."; fi

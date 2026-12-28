# SPDX-License-Identifier: AGPL-3.0
# Puts a new version of Beryl in the place of the one that ends, and opens it. When it does not come up, the one before comes back.
# This is for a Mac app and an AppImage, which are one thing that can be moved. updates.js runs it and says what is what:
#   $1 the app  $2 the new one  $3 the folder for notes  $4 the version before  $5 the new version
#   $6 what the new one has to be: a file's SHA-256, or whose signature a Mac app has (empty: it needs none)
#   $7 the seconds it has to come up  $8 "try" when it is opened only to see whether it does
#   and then the command that opens the app, and ends when the app ends
app=$1 new=$2 notes=$3 from=$4 to=$5 is=$6 patience=$7 how=$8 before=$PPID; shift 8
next="${app%/*}/.${app##*/}.new" old="${app%/*}/.${app##*/}.old"; [ -d "$new" ] && mac=1 || mac=
trap : HUP INT TERM # (what is caught is as usual in what this opens; what is ignored would be ignored there, too)
exec > "$notes/log" 2>&1

note() { printf '{"from":"%s","to":"%s","error":"%s"}\n' "$from" "$to" "$1" > "$notes/last.json"; }
right() { if [ -z "$mac" ]; then [ "$(sha256sum < "$new")" = "$is  -" ]; else [ -z "$is" ] || /usr/bin/codesign --verify --deep --strict "-R=$is" "$new"; fi; }
# the processes that run the app, by their program: on a Mac the app itself, elsewhere the part of an AppImage that lays out what is in it, which is there as long as the app is
running() {
  if [ -z "$mac" ]; then ls -l /proc/[0-9]*/exe 2> /dev/null | while read -r l; do case $l in *" -> $app") l=${l##*/proc/}; echo "${l%%/*}" ;; esac; done
  else ps -axww -o pid=,comm= | while read -r p at; do if [ "$at" = "$app/Contents/MacOS/Beryl" ]; then echo "$p"; fi; done; fi
}
begin() { if [ -n "$mac" ]; then "$@" & else setsid "$@" & fi; pid=$!; }
comes_up() {
  n=0 gone=0
  while [ "$n" -lt $((patience * 10)) ]; do
    [ "$(cat "$notes/up")" = "$to" ] && return 0
    kill -0 "$pid" || gone=$((gone + 1)) # one that finds Beryl open already ends as well, and then the other one is up in a moment
    [ "$gone" -lt 100 ] || return 1
    sleep 0.1; n=$((n + 1))
  done 2> /dev/null
  return 1
}
ended() { n=0; while [ -n "$(running)" ]; do [ "$n" -lt 50 ] || return 1; sleep 0.1; n=$((n + 1)); done; }
# first it is asked to end, then it is made to. (Elsewhere than on a Mac it was opened in a group of its own)
end() { if [ -n "$mac" ]; then kill $(running); else kill "$pid"; fi; ended && return; if [ -n "$mac" ]; then kill -KILL $(running); else kill -KILL "-$pid"; fi; ended; }

cat > /dev/null # Beryl holds the other end of this line until it has ended
n=0; while [ "$n" -lt 600 ] && kill -0 "$before" 2> /dev/null; do sleep 0.1; n=$((n + 1)); done # or almost: on a busy computer the last of it takes a while to go
ended || { echo "Another time: it is open again already ($(running | tr '\n' ' '))"; exit 0; }
if ! right; then why='The new version was damaged, so it was not used.'; rm -rf "$notes/$to"
elif ! { rm -rf "$next" "$old"; mv "$new" "$next"; }; then why='The new version could not be put beside this one.'; rm -rf "$next"
elif [ -n "$(running)" ]; then mv "$next" "$new"; echo 'Another time: it was opened meanwhile'; exit 0
else
  rm -f "$notes/up"; note ''
  if ! { mv "$app" "$old" && mv "$next" "$app"; }; then [ -e "$app" ] || mv "$old" "$app"; rm -rf "$next"; why='The new version could not take the place of this one.'
  else
    begin "$@"; if comes_up; then rm -rf "$old" "$notes/$to"; exit 0; fi
    end; mv "$app" "$next" && mv "$old" "$app"; rm -rf "$next" "$notes/$to"; why="Version $to did not start, so version $from is back."
  fi
fi
note "$why"; [ "$how" = try ] || begin "$@"

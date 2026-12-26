#!/bin/zsh
# SPDX-License-Identifier: AGPL-3.0
# Runs the app straight from the source folder.   scripts/run.sh [VIDEO...]
set -e; R=${0:A:h}/..; [ -x $R/engine/dist/lada-engine ] || $R/engine/build.sh; unset ELECTRON_RUN_AS_NODE; exec $($R/scripts/electron.sh) $R/app "${@:A}"

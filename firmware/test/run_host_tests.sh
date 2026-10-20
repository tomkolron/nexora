#!/bin/sh
# Builds and runs the firmware's host-side unit tests (no board, no PlatformIO).
set -e
here=$(cd "$(dirname "$0")" && pwd)
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
${CXX:-c++} -std=c++17 -Wall -Wextra -Werror -o "$out/aux_policy_test" "$here/aux_policy_test.cpp"
"$out/aux_policy_test"

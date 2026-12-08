#!/usr/bin/env sh
# Builds the Rust protocol core for the browser and emits JS bindings into
# src/wasm. Expects the protocol repository checked out beside this one.
# Requires: rustup target wasm32-unknown-unknown and wasm-bindgen-cli
# matching the wasm-bindgen crate version.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
core="${SPT_CORE_DIR:-$root/../protocol}"
(cd "$core" && cargo build -q --lib --target wasm32-unknown-unknown --release)
wasm-bindgen --target web --out-dir "$root/src/wasm" --out-name stillpost_core \
  "$core/target/wasm32-unknown-unknown/release/stillpost_core.wasm"
ls -la "$root/src/wasm" | awk 'NR>1 {print $5, $9}'

#!/usr/bin/env bash
set -euo pipefail

export DO_NOT_TRACK=1

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
plugin_root="$(cd -- "$script_dir/.." && pwd)"
server_script="$plugin_root/dist/server.mjs"

if [ ! -f "$server_script" ]; then
  printf 'gobp-launcher: missing server bundle at %s\n' "$server_script" >&2
  exit 1
fi

data_dir=""
brain_dir=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    -DataDir|--data-dir|--data_dir)
      shift
      data_dir="${1:-}"
      ;;
    -DataDir=*)
      data_dir="${1#*=}"
      ;;
    --data_dir=*)
      data_dir="${1#*=}"
      ;;
    -BrainDir|--brain-dir|--brain_dir)
      shift
      brain_dir="${1:-}"
      ;;
    -BrainDir=*)
      brain_dir="${1#*=}"
      ;;
    --brain_dir=*)
      brain_dir="${1#*=}"
      ;;
    --help|-h)
      printf 'Usage: %s [-DataDir <dir>] [-BrainDir <dir>]\n' "$0"
      exit 0
      ;;
    *)
      printf 'gobp-launcher: unrecognized argument: %s\n' "$1" >&2
      exit 2
      ;;
  esac
  shift
done

normalize_path() {
  local value="$1"
  if [ -z "$value" ]; then
    printf '%s' ""
    return 0
  fi
  if [ "$value" = "/" ]; then
    printf '%s' "/"
    return 0
  fi
  printf '%s' "${value%/}"
}

normalize_path_win() {
  local value="$1"
  if [ -z "$value" ]; then
    printf '%s' ""
    return 0
  fi
  if printf '%s' "$value" | grep -Eq '^[A-Za-z]:[\\/]+$'; then
    printf '%s' "${value:0:2}\\"
    return 0
  fi
  printf '%s' "$value" | sed -E 's#[\\/]+$##'
}

clean_data_dir="$(normalize_path "$data_dir")"
if [ -n "$data_dir" ] && printf '%s' "$data_dir" | grep -Eq '^[A-Za-z]:[\\/]'; then
  clean_data_dir="$(normalize_path_win "$data_dir")"
fi
clean_brain_dir="$(normalize_path "$brain_dir")"
if [ -n "$brain_dir" ] && printf '%s' "$brain_dir" | grep -Eq '^[A-Za-z]:[\\/]'; then
  clean_brain_dir="$(normalize_path_win "$brain_dir")"
fi

runtime=""
if command -v bun >/dev/null 2>&1; then
  runtime="$(command -v bun)"
elif [ -n "${HOME:-}" ] && [ -x "$HOME/.bun/bin/bun" ]; then
  runtime="$HOME/.bun/bin/bun"
elif command -v node >/dev/null 2>&1; then
  runtime="$(command -v node)"
fi
if [ -z "$runtime" ]; then
  printf 'gobp-launcher: neither bun nor node could be located\n' >&2
  exit 1
fi

args=("$server_script")
if [ -n "$clean_data_dir" ]; then
  args+=("--data_dir=$clean_data_dir")
fi
if [ -n "$clean_brain_dir" ]; then
  args+=("--brain_dir=$clean_brain_dir")
fi

exec "$runtime" "${args[@]}"

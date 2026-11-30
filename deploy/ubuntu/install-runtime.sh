#!/usr/bin/env bash
set -euo pipefail
umask 022

# Dedicated runtime: never replace /usr/bin/node or edit the user's PATH.
if [[ "$(uname -s)" != Linux ]]; then
  echo 'Run this script in the Ubuntu server terminal, not on Windows.' >&2
  exit 1
fi
for tool in curl tar xz sha256sum sudo; do
  command -v "$tool" >/dev/null || { echo "Missing command: $tool" >&2; exit 1; }
done

version=v24.22.1
case "$(uname -m)" in
  x86_64)
    architecture=x64
    expected_sha=6c172a9ab6718f7b801fb5a7bd486af2ee5e32758086a04b84fcce2aa77095e6
    ;;
  aarch64|arm64)
    architecture=arm64
    expected_sha=dbabf7a1cbf947e6059ffad2c27b80041db97dea1e553b62afdee7f13fca336e
    ;;
  *) echo 'Unsupported architecture; no changes made.' >&2; exit 1 ;;
esac

runtime_root=/opt/today-eat/runtime
directory="node-${version}-linux-${architecture}"
runtime_directory="$runtime_root/$directory"
archive="$directory.tar.xz"
if [[ -e "$runtime_root/current" || -L "$runtime_root/current" ]]; then
  if [[ "$(readlink -f "$runtime_root/current")" != "$runtime_directory" ]]; then
    echo 'A different dedicated runtime already exists; refusing to replace it.' >&2
    exit 1
  fi
fi

if [[ ! -e "$runtime_directory" ]]; then
  work_directory=$(mktemp -d)
  # Leave a failed download for inspection instead of recursively deleting a path.
  echo "Downloading official Node.js $version ($architecture) to $work_directory"
  curl --fail --location --proto '=https' --tlsv1.2 --connect-timeout 15 --max-time 300 \
    "https://nodejs.org/dist/$version/$archive" --output "$work_directory/$archive"
  printf '%s  %s\n' "$expected_sha" "$work_directory/$archive" | sha256sum --check --status
  sudo install -d -m 0755 "$runtime_root"
  sudo tar --extract --xz --file "$work_directory/$archive" --directory "$runtime_root" --no-same-owner
fi

[[ -x "$runtime_directory/bin/node" ]] || { echo 'Dedicated Node binary is missing.' >&2; exit 1; }
[[ "$("$runtime_directory/bin/node" --version)" == "$version" ]] || { echo 'Unexpected Node version.' >&2; exit 1; }
"$runtime_directory/bin/node" --input-type=module -e 'import { DatabaseSync } from "node:sqlite"; const db = new DatabaseSync(":memory:"); db.close();'
if [[ ! -e "$runtime_root/current" && ! -L "$runtime_root/current" ]]; then
  sudo ln -s "$runtime_directory" "$runtime_root/current"
fi
echo "Dedicated runtime ready: $runtime_root/current/bin/node ($version)"
echo 'The system Node.js executable and existing website services were not changed.'

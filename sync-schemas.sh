#!/bin/bash
set -e

CLIENT_REPO="${1:-../Milesto}"
TARGET_DIR="src/shared"

if [ ! -d "$CLIENT_REPO/shared" ]; then
    echo "Error: Client repo shared/ directory not found at $CLIENT_REPO/shared"
    echo "Usage: $0 [path-to-milesto-repo]"
    exit 1
fi

rm -rf "$TARGET_DIR"
mkdir -p "$TARGET_DIR"
cp -r "$CLIENT_REPO/shared/"* "$TARGET_DIR/"

echo "Synced schemas from $CLIENT_REPO/shared to $TARGET_DIR"
echo "Files copied:"
ls -la "$TARGET_DIR/"

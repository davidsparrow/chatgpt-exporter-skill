#!/bin/sh
# Install dependencies and symlink this skill into Claude Code, OpenAI Codex,
# and Gemini / Antigravity skill directories.
#
# Usage: ./install.sh [--name chatgpt-exporter]

set -e

SKILL_DIR="$(cd "$(dirname "$0")" && pwd)"
SKILL_NAME="chatgpt-exporter"

if [ "$1" = "--name" ] && [ -n "$2" ]; then
    SKILL_NAME="$2"
fi

echo "Installing dependencies in $SKILL_DIR..."
npm install --prefix "$SKILL_DIR"

chmod +x "$SKILL_DIR/scripts/start-chrome.sh" "$SKILL_DIR/install.sh"

link_skill() {
    TARGET_PARENT="$1"
    TARGET_PATH="$TARGET_PARENT/$SKILL_NAME"
    mkdir -p "$TARGET_PARENT"
    if [ -L "$TARGET_PATH" ]; then
        rm -f "$TARGET_PATH"
    elif [ -e "$TARGET_PATH" ]; then
        BACKUP="/tmp/${SKILL_NAME}.backup.$(date +%Y%m%d%H%M%S)"
        echo "Backing up existing directory $TARGET_PATH -> $BACKUP"
        mv "$TARGET_PATH" "$BACKUP"
    fi
    ln -s "$SKILL_DIR" "$TARGET_PATH"
    echo "Linked $TARGET_PATH -> $SKILL_DIR"
}

link_skill "$HOME/.claude/skills"
link_skill "$HOME/.agents/skills"
link_skill "$HOME/.codex/skills"

echo ""
echo "Done! '$SKILL_NAME' is now available to Claude Code, Codex, and Gemini/Antigravity."
echo "Next: run 'node $SKILL_DIR/scripts/config.mjs show' to check or set your default export folder."

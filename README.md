# ChatGPT Exporter Skill

A portable, cross-agent skill for **Claude Code**, **OpenAI Codex**, and **Gemini / Antigravity** that exports live ChatGPT conversations over Chrome DevTools Protocol (CDP) — including ChatGPT's interactive **DIL (`model_dil_v2`)** graphics (`<svg>` cards, `<box>`, `<grid>`, `<Chart>`, `<canvas>`) that standard Markdown-based exporters drop.

## Features

- **Rich Offline HTML Export (`scripts/export-rich-html.mjs`)**: Scrolls through ChatGPT's virtualized conversation DOM, waits for every DIL graphic and photo to render, inlines all stylesheets and images as data URLs, includes a built-in **Light / Dark theme toggle** (automatically syncing SVG `currentColor` contrast), and saves a single self-contained `.html` file.
- **Automatic Vector SVG Extraction**: When a thread contains ChatGPT-generated SVG graphics, saves them as standalone editable `.svg` files in `<Title>-graphics/` alongside the HTML.
- **Additional Formats (`scripts/export.mjs`)**: Bundles `dist/chatgpt.user.js` (from [`pionxzh/chatgpt-exporter`](https://github.com/pionxzh/chatgpt-exporter)) for **Markdown**, **JSON** (OpenAI Official / TavernAI / Ooba), **PNG Screenshot**, and **Export All**.
- **Thread Search (`scripts/find-thread.mjs`)**: Search your ChatGPT history by title/keyword and open matching conversations automatically.
- **Persistent Config (`scripts/config.mjs`)**: Saves your preferred output folder once in `~/.config/chatgpt-exporter-skill/config.json` (shared across Claude, Codex, and Gemini, kept out of git) while allowing one-off `--out` overrides or permanent `--set-out` changes anytime.

## Prerequisites

- **Node.js 22+** (uses built-in global `WebSocket` and `fetch`)
- **Google Chrome**

## Installation (Claude + Codex + Gemini)

Clone the repository and run the included installer once:

```sh
git clone https://github.com/davidsparrow/chatgpt-exporter-skill.git
cd chatgpt-exporter-skill
./install.sh
```

This installs `jszip` (`npm install`) and symlinks this folder into:

- `~/.claude/skills/chatgpt-exporter` (Claude Code)
- `~/.agents/skills/chatgpt-exporter` (Gemini / Antigravity & Codex)
- `~/.codex/skills/chatgpt-exporter` (OpenAI Codex CLI)

Because all three agents symlink to this single directory, running `git pull` updates all of them at once.

## Quick CLI Reference

```sh
# 1. Start (or reuse) dedicated Chrome on CDP port 9222
./scripts/start-chrome.sh

# 2. Set or view default export directory
node scripts/config.mjs show
node scripts/config.mjs set-out ~/chatgpt-exports

# 3. Search & open a thread
node scripts/find-thread.mjs "My Thread Title" --open

# 4. Export as Rich HTML (+ standalone .svg files if present)
node scripts/export-rich-html.mjs --overwrite

# 5. Export to a one-off directory without changing default
node scripts/export-rich-html.mjs --out ~/Desktop/project-exports

# 6. Export Markdown or JSON via userscript
node scripts/inject.mjs
node scripts/export.mjs Markdown
node scripts/export.mjs JSON "OpenAI Official Format"
```

## Credits & License

Bundles the prebuilt userscript (`dist/chatgpt.user.js`) and base CDP helper scripts from [pionxzh/chatgpt-exporter](https://github.com/pionxzh/chatgpt-exporter) (MIT License), extended with cross-agent skill packaging, live-DOM rich HTML export (`export-rich-html.mjs`) for ChatGPT DIL/SVG graphics, thread search (`find-thread.mjs`), and persistent user config (`config.mjs`).

Licensed under the [MIT License](./LICENSE).

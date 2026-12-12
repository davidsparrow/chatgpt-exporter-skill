---
name: chatgpt-exporter
description: >-
  Export ChatGPT conversations as self-contained offline HTML (preserving all
  ChatGPT-generated DIL graphics, SVG cards, charts, math, and embedded photos),
  Markdown, JSON, or PNG screenshots via Chrome DevTools Protocol (CDP). Use
  whenever the user asks to export, download, archive, or re-export ChatGPT
  threads or extract ChatGPT-generated SVG graphics.
---

# ChatGPT Thread Exporter

Cross-agent skill (Claude Code, OpenAI Codex, Gemini / Antigravity) for
exporting live ChatGPT conversations from `chatgpt.com` over Chrome DevTools
Protocol (CDP). Requires **Node.js 22+** and **Google Chrome**.

Run all commands below from this skill's directory (the folder containing this
`SKILL.md`).

## 1. Check Saved Output Directory (One-Time Selection)

User preferences live outside the skill repo at
`~/.config/chatgpt-exporter-skill/config.json`, so the same default applies
across Claude, Codex, and Gemini.

```sh
node scripts/config.mjs show
```

- **If `outDir` is not set yet**: Ask the user where they want exports saved,
  then pass `--set-out "<dir>"` on the export command (or run
  `node scripts/config.mjs set-out "<dir>"`). This saves their choice once so
  future runs use it automatically.
- **One-off export to another folder**: Pass `--out "<dir>"` (does not overwrite
  the saved default).
- **Change default folder later**: Pass `--set-out "<dir>"` or run
  `node scripts/config.mjs set-out "<dir>"`.

## 2. Launch / Reuse Dedicated Chrome

```sh
scripts/start-chrome.sh
```

- Starts a dedicated Chrome window on CDP port `9222` using an isolated profile
  (`~/.chrome-chatgpt-test`) so login sessions persist independently of the
  user's daily browser.
- If the user is not signed in yet (or Cloudflare/session expired), pause and
  ask them to sign in manually in that Chrome window. Never bypass login or
  CAPTCHA challenges.

## 3. Find & Open a Thread

If the user has not already opened the thread in Chrome, search and navigate to
it by title or keyword:

```sh
node scripts/find-thread.mjs --recent --limit 15
node scripts/find-thread.mjs "Thread Title" --open
```

If the user already opened the thread in the Chrome window, verify what's open:

```sh
node scripts/eval.mjs -e "return { href: location.href, title: document.title }"
```

## 4. Export the Thread

### Rich HTML (Default — Recommended for HTML)

Captures the live rendered DOM across all virtualized turns, preserving **all**
ChatGPT-generated DIL (`model_dil_v2`) graphics (`<svg>`, `<box>`, `<card>`,
`<grid>`, `<Chart>`, `<canvas>`), KaTeX math, stylesheets, and embedded offline
photos, with a built-in **Light / Dark theme toggle** that also adapts inline
SVG `currentColor` contrast.

```sh
node scripts/export-rich-html.mjs [--overwrite] [--out <dir>] [--set-out <dir>] [--extract-svgs | --no-extract-svgs]
```

- Uses the saved `outDir` automatically unless `--out` or `--set-out` is passed.
- Pass `--overwrite` when re-exporting a thread to replace the existing file.
- By default (`extractSvgs: "auto"`), any ChatGPT-generated SVG graphics are
  both embedded inline in the HTML **and** extracted as standalone `.svg` files
  in `<outDir>/ChatGPT-<Title>-graphics/` (no folder is created if the thread
  has 0 SVGs). Toggle via `--no-extract-svgs` or
  `node scripts/config.mjs set-extract-svgs never|auto|always`.
- Long threads (40+ turns / many images) take ~30–120s while scrolling through
  virtualized turns and inlining images; allow a generous command timeout.

### Markdown, JSON, PNG Screenshot, or Export All (Userscript)

For non-HTML formats (or batch Export All), inject the bundled
`dist/chatgpt.user.js` (`pionxzh/chatgpt-exporter`) and trigger its menu item:

```sh
node scripts/inject.mjs
node scripts/export.mjs Markdown [--overwrite] [--out <dir>]
node scripts/export.mjs JSON "OpenAI Official Format" [--overwrite] [--out <dir>]
node scripts/export.mjs Screenshot [--overwrite] [--out <dir>]
```

- A full page reload (`location.href = ...`) drops the injected userscript;
  re-run `node scripts/inject.mjs` (or `--reload` to refresh and re-inject).
- Navigating by clicking sidebar links via `scripts/click.mjs` keeps the
  injection alive.

## 5. Troubleshooting Future ChatGPT Updates

If ChatGPT changes its DOM selectors or API responses, use the bundled CDP
diagnostic helpers to inspect the live page without guessing:

```sh
node scripts/eval.mjs -e "return document.querySelectorAll('[data-talvt-turn-state]').length"
node scripts/console.mjs --seconds 5
node scripts/click.mjs "Label" --selector "nav a"
```

Common gotchas:

- **Blank turns or stalled scrolling**: ChatGPT pauses virtualized list and DIL
  rendering when the Chrome window is minimized or occluded. `export-rich-html.mjs`
  calls `Page.bringToFront`, so keep the Chrome window unminimized during export.
- **Unresponsive dialog**: If a JS alert/confirm opened while no CDP script was
  attached, close and reopen the tab via CDP:
  `curl -s http://127.0.0.1:9222/json/list`,
  `curl -s http://127.0.0.1:9222/json/close/<id>`, then
  `curl -s -X PUT "http://127.0.0.1:9222/json/new?https://chatgpt.com/"`.
- **Port conflict**: Override the CDP port with `CDP_PORT=9223`.

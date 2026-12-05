// Persistent user configuration for chatgpt-exporter-skill.
// Stored outside the skill repo at ~/.config/chatgpt-exporter-skill/config.json
// so preferences persist across Claude, Codex, and Gemini without polluting git.
//
// CLI usage:
//   node scripts/config.mjs show
//   node scripts/config.mjs set-out /path/to/exports
//   node scripts/config.mjs set-extract-svgs auto|always|never
//   node scripts/config.mjs reset

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const CONFIG_PATH = process.env.CHATGPT_EXPORTER_CONFIG
    || join(homedir(), '.config', 'chatgpt-exporter-skill', 'config.json')

export const expandHome = (p) => {
    if (!p) return p
    if (p === '~') return homedir()
    if (p.startsWith('~/')) return join(homedir(), p.slice(2))
    return resolve(p)
}

export function loadConfig() {
    if (!existsSync(CONFIG_PATH)) return {}
    try {
        return JSON.parse(readFileSync(CONFIG_PATH, 'utf8'))
    }
    catch {
        return {}
    }
}

export function saveConfig(patch) {
    const next = { ...loadConfig(), ...patch }
    mkdirSync(dirname(CONFIG_PATH), { recursive: true })
    writeFileSync(CONFIG_PATH, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    return next
}

export function resolveOutDir({ cliOut, setOut } = {}) {
    if (setOut) {
        const expanded = expandHome(setOut)
        saveConfig({ outDir: expanded })
        return expanded
    }
    if (cliOut) return expandHome(cliOut)
    const cfg = loadConfig()
    if (cfg.outDir) return expandHome(cfg.outDir)
    return null
}

// Run as CLI when executed directly
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [cmd, val] = process.argv.slice(2)
    if (!cmd || cmd === 'show') {
        console.log(JSON.stringify({ configPath: CONFIG_PATH, ...loadConfig() }, null, 2))
    }
    else if (cmd === 'set-out') {
        if (!val) {
            console.error('Usage: node scripts/config.mjs set-out <directory>')
            process.exit(1)
        }
        const updated = saveConfig({ outDir: expandHome(val) })
        console.log(JSON.stringify({ configPath: CONFIG_PATH, ...updated }, null, 2))
    }
    else if (cmd === 'set-extract-svgs') {
        if (!['auto', 'always', 'never'].includes(val)) {
            console.error('Usage: node scripts/config.mjs set-extract-svgs auto|always|never')
            process.exit(1)
        }
        const updated = saveConfig({ extractSvgs: val })
        console.log(JSON.stringify({ configPath: CONFIG_PATH, ...updated }, null, 2))
    }
    else if (cmd === 'reset') {
        rmSync(CONFIG_PATH, { force: true })
        console.log(`removed ${CONFIG_PATH}`)
    }
    else {
        console.error('Unknown command. Use: show | set-out <dir> | set-extract-svgs auto|always|never | reset')
        process.exit(1)
    }
}

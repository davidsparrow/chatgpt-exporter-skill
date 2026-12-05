// Click a ChatGPT Exporter userscript menu item in the ChatGPT tab, wait for
// the download, move it to the output folder and unpack it if it is a zip.
// A second label clicks an item in the dialog the first one opens, such as:
//   node scripts/export.mjs JSON "OpenAI Official Format"
//
// Usage:
//   node scripts/export.mjs <menu item> [dialog item] [--out dir] [--set-out dir] [--overwrite] [--timeout seconds]

import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import JSZip from 'jszip'
import { connect } from './cdp.mjs'
import { resolveOutDir } from './config.mjs'

const args = process.argv.slice(2)
const option = (name, fallback) => {
    const index = args.indexOf(name)
    if (index === -1) return fallback
    return args.splice(index, 2)[1]
}
const takeFlag = (name) => {
    const idx = args.indexOf(name)
    if (idx === -1) return false
    args.splice(idx, 1)
    return true
}

const cliOut = option('--out', null)
const setOut = option('--set-out', null)
const overwrite = takeFlag('--overwrite')
const timeout = Number(option('--timeout', 300)) * 1000
const [item, dialogItem] = args

if (!item) {
    console.error('Usage: node scripts/export.mjs <menu item> [dialog item] [--out dir] [--set-out dir] [--overwrite] [--timeout seconds]')
    process.exit(1)
}

const outDir = resolveOutDir({ cliOut, setOut })
if (!outDir) {
    console.error('NO_OUT_DIR: No output directory configured. Ask the user where to save exports and pass --set-out <dir> (to save as default) or --out <dir> (one-time).')
    process.exit(2)
}

const downloadDir = mkdtempSync(join(tmpdir(), 'chatgpt-exporter-download-'))
const browser = await connect({ target: 'browser' })
await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir })

const cdp = await connect()
let alerted = null
cdp.on('Page.javascriptDialogOpening', ({ type, message }) => {
    if (type === 'alert') alerted = message
})
await cdp.run(`
    const clickItem = async (label) => {
        for (let i = 0; i < 20; i++) {
            const el = [...document.querySelectorAll('.ce-menu-item')].find(e => e.textContent.trim() === label)
            if (el) return el.click()
            await new Promise(r => setTimeout(r, 100))
        }
        throw new Error('Menu item not found: ' + label)
    }
    const trigger = document.querySelector('.ce-nav-trigger')
    if (!trigger) throw new Error('Exporter userscript not injected. Run scripts/inject.mjs first.')
    trigger.click()
    await clickItem(${JSON.stringify(item)})
    ${dialogItem ? `await clickItem(${JSON.stringify(dialogItem)})` : ''}
`)
console.log('clicked', [item, dialogItem].filter(Boolean).join(' > '))

const deadline = Date.now() + timeout
let file = null
let lastSize = -1
while (Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 1000))
    if (alerted !== null) break
    const added = readdirSync(downloadDir).filter(name => !name.endsWith('.crdownload') && !name.startsWith('.'))
    if (added.length === 0) continue
    const candidate = join(downloadDir, added[0])
    const size = statSync(candidate).size
    if (candidate === file && size === lastSize) break
    file = candidate
    lastSize = size
}
cdp.close()
browser.close()
if (!file) {
    rmSync(downloadDir, { recursive: true, force: true })
    console.error(alerted !== null
        ? `The page alerted instead of downloading: ${alerted}`
        : `No download within ${timeout / 1000}s. Check the page console for errors.`)
    process.exit(1)
}

mkdirSync(outDir, { recursive: true })
let target = join(outDir, basename(file))
if (!overwrite) {
    for (let n = 1; existsSync(target); n++) {
        target = join(outDir, `${basename(file, extname(file))}-${n}${extname(file)}`)
    }
}
renameSync(file, target)
rmSync(downloadDir, { recursive: true, force: true })
console.log('saved', target, `${(lastSize / 1024 / 1024).toFixed(2)}MB`)

if (target.endsWith('.zip')) {
    const zip = await JSZip.loadAsync(readFileSync(target))
    const dir = target.slice(0, -4)
    mkdirSync(dir, { recursive: true })
    for (const entry of Object.values(zip.files)) {
        if (entry.dir) continue
        const path = join(dir, basename(entry.name))
        writeFileSync(path, await entry.async('nodebuffer'))
        console.log('  ', path)
    }
}

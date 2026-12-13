// Export the currently open ChatGPT conversation as a self-contained HTML file
// captured from the live rendered DOM — preserving ALL ChatGPT-generated DIL
// graphics (<svg> cards, <box>, <grid>, <card>, <Chart>, <canvas>) as well as
// all photos, math, and full conversation text.
//
// Usage:
//   node scripts/export-rich-html.mjs [--out dir] [--set-out dir] [--overwrite] [--extract-svgs | --no-extract-svgs]

import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { connect } from './cdp.mjs'
import { loadConfig, resolveOutDir } from './config.mjs'

const args = process.argv.slice(2)
const takeOption = (name, fallback) => {
    const idx = args.indexOf(name)
    if (idx === -1) return fallback
    return args.splice(idx, 2)[1]
}
const takeFlag = (name) => {
    const idx = args.indexOf(name)
    if (idx === -1) return false
    args.splice(idx, 1)
    return true
}

const cliOut = takeOption('--out', null)
const setOut = takeOption('--set-out', null)
const overwrite = takeFlag('--overwrite')
const forceExtract = takeFlag('--extract-svgs')
const forceNoExtract = takeFlag('--no-extract-svgs')

const outDir = resolveOutDir({ cliOut, setOut })
if (!outDir) {
    console.error('NO_OUT_DIR: No output directory configured. Ask the user where to save exports and pass --set-out <dir> (to save as default) or --out <dir> (one-time).')
    process.exit(2)
}

const cfg = loadConfig()
const extractMode = forceExtract ? 'always' : forceNoExtract ? 'never' : (cfg.extractSvgs || 'auto')

const sanitize = name => name
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 120) || 'conversation'

const cdp = await connect()
// ChatGPT pauses virtualized list & DIL rendering when the tab is hidden/occluded.
await cdp.send('Page.bringToFront')

// Phase 1: Initialize capture state & fetch exact main-branch turn order from API
const init = await cdp.run(`
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const match = location.pathname.match(/\\/c\\/([a-f0-9-]+)/i);
    if (!match) throw new Error('Not on a ChatGPT conversation page: ' + location.href);
    const convId = match[1];

    const session = await fetch('/api/auth/session').then(r => r.json());
    const headers = session?.accessToken ? { Authorization: 'Bearer ' + session.accessToken } : {};
    const conv = await fetch('/backend-api/conversation/' + convId, { headers }).then(r => r.json());
    const title = conv.title || document.title || 'ChatGPT Conversation';

    const chain = [];
    let cur = conv.current_node;
    while (cur) {
        const node = conv.mapping[cur];
        if (node?.message) chain.push(node);
        cur = node?.parent;
    }
    chain.reverse();

    // Group chain into chronological conversation turns (user + all assistant/tool replies,
    // including image-generation-only tool turns).
    const expectedTurns = [];
    const expectedMap = new Map();
    let currentTurn = null;
    for (const node of chain) {
        const m = node.message;
        const role = m.author?.role;
        if (role === 'system') continue;
        const parts = m.content?.parts || [];
        const text = parts.filter(p => typeof p === 'string').join('\\n');
        const assetIds = parts.filter(p => typeof p === 'object' && p?.asset_pointer).map(p => p.asset_pointer);
        if (role === 'user') {
            currentTurn = {
                id: node.id,
                order: expectedTurns.length,
                expectedSvgs: 0,
                assetSet: new Set(assetIds),
                hasDil: false,
            };
            expectedTurns.push(currentTurn);
            expectedMap.set(node.id, currentTurn);
        } else if (role === 'assistant' || role === 'tool') {
            if (!currentTurn) {
                currentTurn = {
                    id: node.id,
                    order: expectedTurns.length,
                    expectedSvgs: 0,
                    assetSet: new Set(),
                    hasDil: false,
                };
                expectedTurns.push(currentTurn);
            }
            expectedMap.set(node.id, currentTurn);
            for (const a of assetIds) currentTurn.assetSet.add(a);
            if (role === 'assistant' && m.recipient === 'all') {
                currentTurn.expectedSvgs += (text.match(/<svg[\\s>]/g) || []).length;
                if (m.metadata?.model_dil_v2) currentTurn.hasDil = true;
            }
        }
    }
    for (const t of expectedTurns) {
        t.expectedAssets = t.assetSet.size;
        delete t.assetSet;
    }

    const findTurnEls = () => [...document.querySelectorAll('[data-talvt-turn-state]')];
    for (let i = 0; i < 20 && findTurnEls().length === 0; i++) await sleep(300);
    const firstTurn = findTurnEls()[0];
    if (!firstTurn) throw new Error('No conversation turns found in DOM.');

    let scroller = document.querySelector('.thread-scroll-container');
    if (!scroller) {
        scroller = firstTurn;
        while (scroller) {
            const ovY = getComputedStyle(scroller).overflowY;
            if ((ovY === 'auto' || ovY === 'scroll') && scroller.scrollHeight > scroller.clientHeight + 20) break;
            scroller = scroller.parentElement;
        }
    }
    if (!scroller) scroller = document.scrollingElement || document.documentElement;

    const imgCache = new Map();
    const inlineImageSrc = async (img) => {
        const src = img.getAttribute('src') || img.src || '';
        if (!src || src.startsWith('data:')) return src;
        if (imgCache.has(src)) return imgCache.get(src);
        const sameOrigin = src.startsWith('blob:') || src.startsWith('/') || src.startsWith(location.origin);
        try {
            const fetchOpts = sameOrigin
                ? { credentials: 'include', signal: AbortSignal.timeout(8000) }
                : { mode: 'cors', credentials: 'omit', signal: AbortSignal.timeout(5000) };
            const resp = await fetch(src, fetchOpts);
            if (resp.ok) {
                const blob = await resp.blob();
                const dataUrl = await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onloadend = () => resolve(reader.result);
                    reader.onerror = reject;
                    reader.readAsDataURL(blob);
                });
                if (typeof dataUrl === 'string' && dataUrl.startsWith('data:')) {
                    imgCache.set(src, dataUrl);
                    return dataUrl;
                }
            }
        } catch {}
        try {
            if (img.complete && img.naturalWidth > 0) {
                const c = document.createElement('canvas');
                c.width = img.naturalWidth;
                c.height = img.naturalHeight;
                c.getContext('2d').drawImage(img, 0, 0);
                const dataUrl = c.toDataURL('image/png');
                imgCache.set(src, dataUrl);
                return dataUrl;
            }
        } catch {}
        imgCache.set(src, src);
        return src;
    };

    const captured = new Map();

    const captureVisibleTurns = async () => {
        const turns = findTurnEls();
        for (const turn of turns) {
            const userKeyEl = turn.querySelector('[data-content-search-unit-key$=":0:user"]');
            const userId = userKeyEl ? userKeyEl.dataset.contentSearchUnitKey.split(':')[0] : null;
            const respEls = [...turn.querySelectorAll('[data-response-body]')];
            const respId = respEls.length ? respEls[respEls.length - 1].dataset.responseBody : null;
            const info = (userId && expectedMap.get(userId))
                || (respId && expectedMap.get(respId))
                || (respEls.map(e => expectedMap.get(e.dataset.responseBody)).find(Boolean))
                || (userId || respId ? { id: userId || respId, order: 999999, expectedSvgs: 0, expectedAssets: 0, hasDil: false } : null);
            if (!info) continue;
            const id = info.id;
            const prev = captured.get(id);
            if (prev && prev.complete) continue;

            if (info.expectedSvgs > 0) {
                const countNow = () => turn.querySelectorAll('img[src^="data:image/svg"]').length;
                if (countNow() < info.expectedSvgs) {
                    const deadline = Date.now() + 2500;
                    while (Date.now() < deadline && countNow() < info.expectedSvgs) {
                        await sleep(150);
                    }
                }
            }

            if (info.expectedAssets > 0) {
                const readyAssets = () => [...turn.querySelectorAll('img')]
                    .filter(i => !i.src.startsWith('data:image/svg') && i.complete && i.naturalWidth >= 100).length;
                if (readyAssets() < info.expectedAssets) {
                    const deadline = Date.now() + 4500;
                    while (Date.now() < deadline && readyAssets() < info.expectedAssets) {
                        await sleep(200);
                    }
                }
            }

            const liveImgs = [...turn.querySelectorAll('img')];
            if (liveImgs.some(i => !i.complete)) {
                const deadline = Date.now() + 2000;
                while (Date.now() < deadline && liveImgs.some(i => !i.complete)) {
                    await sleep(150);
                }
            }

            const inlinedSrcs = new Map();
            const imgDims = new Map();
            const uniqueImgs = [];
            const seenOrig = new Set();
            for (const img of liveImgs) {
                const orig = img.getAttribute('src') || img.src || '';
                if (orig && !orig.startsWith('data:image/svg')) {
                    imgDims.set(orig, { w: img.naturalWidth || 0, h: img.naturalHeight || 0 });
                }
                if (orig && !orig.startsWith('data:') && !seenOrig.has(orig)) {
                    seenOrig.add(orig);
                    uniqueImgs.push([orig, img]);
                }
            }
            await Promise.all(uniqueImgs.map(async ([orig, img]) => {
                inlinedSrcs.set(orig, await inlineImageSrc(img));
            }));

            const canvasDataUrls = [...turn.querySelectorAll('canvas')].map(c => {
                try { return c.toDataURL('image/png'); } catch { return null; }
            });

            const clone = turn.cloneNode(true);

            const clonedCanvases = [...clone.querySelectorAll('canvas')];
            clonedCanvases.forEach((c, idx) => {
                const url = canvasDataUrls[idx];
                if (url) {
                    const img = document.createElement('img');
                    img.src = url;
                    img.style.maxWidth = '100%';
                    img.style.height = 'auto';
                    c.replaceWith(img);
                }
            });

            const svgs = [];
            const rasterImgs = [];
            let svgCount = 0;
            let imgCount = 0;
            let loadedAssetCount = 0;
            for (const img of clone.querySelectorAll('img')) {
                const orig = img.getAttribute('src') || '';
                if (orig.startsWith('data:image/svg+xml')) {
                    svgCount++;
                    svgs.push(orig);
                    img.removeAttribute('loading');
                } else if (inlinedSrcs.has(orig)) {
                    const inlined = inlinedSrcs.get(orig);
                    img.setAttribute('src', inlined);
                    img.removeAttribute('srcset');
                    img.removeAttribute('loading');
                    imgCount++;
                    const dims = imgDims.get(orig) || { w: 0, h: 0 };
                    if (dims.w >= 100 || orig.startsWith('blob:')) {
                        loadedAssetCount++;
                        if (inlined.startsWith('data:image/')) rasterImgs.push(inlined);
                    }
                } else if (orig) {
                    imgCount++;
                    if (orig.startsWith('data:image/') && orig.length > 8000) {
                        loadedAssetCount++;
                        rasterImgs.push(orig);
                    }
                }
            }

            clone.querySelectorAll('script, iframe, noscript').forEach(el => el.remove());
            const noisyLabels = /^(copy|good response|bad response|read aloud|share|more actions|switch model|regenerate|try again|edit message|copy code)$/i;
            for (const btn of [...clone.querySelectorAll('button')]) {
                const label = (btn.getAttribute('aria-label') || btn.textContent || '').trim();
                const testid = btn.getAttribute('data-testid') || '';
                if (noisyLabels.test(label) || /copy-turn|good-response|bad-response|voice-play|model-switcher/.test(testid)) {
                    btn.remove();
                }
            }

            const html = clone.outerHTML;
            const complete = svgCount >= info.expectedSvgs && loadedAssetCount >= info.expectedAssets;
            const score = (c) => (c.svgCount * 100) + (c.loadedAssetCount * 1000) + c.html.length / 100000;
            const candidate = { id, order: info.order, html, svgCount, imgCount, loadedAssetCount, complete, svgs, rasterImgs };
            if (!prev || score(candidate) > score(prev)) {
                captured.set(id, candidate);
            }
        }
    };

    window.__ceRichExport = {
        title,
        convId,
        expectedTurns,
        expectedMap,
        scroller,
        captured,
        captureVisibleTurns,
        sleep,
    };

    return {
        title,
        convId,
        expectedCount: expectedTurns.length,
        expectedSvgs: expectedTurns.reduce((s, t) => s + t.expectedSvgs, 0),
        scrollHeight: scroller.scrollHeight,
        scrollTop: Math.round(scroller.scrollTop),
    };
`)

console.log(`exporting "${init.title}" (${init.expectedCount} expected turns, ${init.expectedSvgs} expected SVGs)`)

// Phase 2: Scroll up to top in batches of 10 steps
let topHits = 0
for (let batch = 0; batch < 40; batch++) {
    const st = await cdp.run(`
        const S = window.__ceRichExport;
        const stepSize = () => Math.max(450, Math.floor(S.scroller.clientHeight * 0.72));
        let topHits = ${topHits};
        for (let i = 0; i < 10; i++) {
            await S.captureVisibleTurns();
            const firstId = S.expectedTurns[0]?.id;
            if (S.scroller.scrollTop <= 5) {
                topHits++;
                if (topHits >= 4 && (!firstId || S.captured.has(firstId))) break;
                if (topHits >= 8) break;
                await S.sleep(450);
            } else {
                topHits = 0;
            }
            S.scroller.scrollTop = Math.max(0, S.scroller.scrollTop - stepSize());
            await S.sleep(180);
        }
        return {
            topHits,
            done: topHits >= 4 && (!S.expectedTurns[0]?.id || S.captured.has(S.expectedTurns[0].id)) || topHits >= 8,
            scrollTop: Math.round(S.scroller.scrollTop),
            scrollHeight: S.scroller.scrollHeight,
            captured: S.captured.size,
            svgs: [...S.captured.values()].reduce((a, b) => a + b.svgCount, 0),
        };
    `)
    topHits = st.topHits
    console.log(`[up ${batch + 1}] captured=${st.captured}/${init.expectedCount} svgs=${st.svgs} scroll=${st.scrollTop}/${st.scrollHeight}`)
    if (st.done) break
}

// Phase 3: Scroll back down to bottom to catch any remaining/missed turns
let bottomHits = 0
for (let batch = 0; batch < 40; batch++) {
    const st = await cdp.run(`
        const S = window.__ceRichExport;
        const stepSize = () => Math.max(450, Math.floor(S.scroller.clientHeight * 0.72));
        let bottomHits = ${bottomHits};
        let done = false;
        for (let i = 0; i < 10; i++) {
            await S.captureVisibleTurns();
            const allComplete = S.expectedTurns.every(t => S.captured.has(t.id) && S.captured.get(t.id).complete);
            const atBottom = S.scroller.scrollTop + S.scroller.clientHeight >= S.scroller.scrollHeight - 10;
            if (allComplete) { done = true; break; }
            if (atBottom) {
                bottomHits++;
                if (bottomHits >= 4) { done = true; break; }
                await S.sleep(450);
            } else {
                bottomHits = 0;
            }
            S.scroller.scrollTop = Math.min(S.scroller.scrollHeight, S.scroller.scrollTop + stepSize());
            await S.sleep(180);
        }
        return {
            bottomHits,
            done,
            scrollTop: Math.round(S.scroller.scrollTop),
            scrollHeight: S.scroller.scrollHeight,
            captured: S.captured.size,
            svgs: [...S.captured.values()].reduce((a, b) => a + b.svgCount, 0),
        };
    `)
    bottomHits = st.bottomHits
    console.log(`[down ${batch + 1}] captured=${st.captured}/${init.expectedCount} svgs=${st.svgs} scroll=${st.scrollTop}/${st.scrollHeight}`)
    if (st.done) break
}

// Phase 4: Collect document styles & turn metadata
const meta = await cdp.run(`
    const S = window.__ceRichExport;
    const cssChunks = [];
    for (const ss of [...document.styleSheets]) {
        try {
            const rules = [...ss.cssRules].map(r => r.cssText).join('\\n');
            if (rules.trim()) cssChunks.push(rules);
        } catch {
            if (ss.href) {
                try {
                    const txt = await fetch(ss.href, { signal: AbortSignal.timeout(4000) }).then(r => r.text());
                    if (txt.trim()) cssChunks.push(txt);
                } catch {}
            }
        }
    }
    const ordered = [...S.captured.values()].sort((a, b) => a.order - b.order);
    S.ordered = ordered;
    const missing = S.expectedTurns.filter(t => !S.captured.has(t.id)).map(t => t.id);
    return {
        title: S.title,
        htmlClass: document.documentElement.className,
        htmlTheme: document.documentElement.getAttribute('data-theme') || (document.documentElement.classList.contains('dark') ? 'dark' : 'light'),
        htmlStyle: document.documentElement.getAttribute('style') || '',
        bodyClass: document.body.className,
        css: cssChunks.join('\\n\\n'),
        capturedCount: ordered.length,
        expectedCount: S.expectedTurns.length,
        missing,
        totalSvgs: ordered.reduce((s, t) => s + t.svgCount, 0),
        expectedSvgs: S.expectedTurns.reduce((s, t) => s + t.expectedSvgs, 0),
        totalImgs: ordered.reduce((s, t) => s + t.imgCount, 0),
    };
`)

// Phase 5: Pull each captured turn individually (avoids giant WebSocket frames)
const turns = []
for (let i = 0; i < meta.capturedCount; i++) {
    const t = await cdp.run(`
        const item = window.__ceRichExport.ordered[${i}];
        return { id: item.id, html: item.html, svgs: item.svgs, rasterImgs: item.rasterImgs || [] };
    `)
    turns.push(t)
}
await cdp.run(`delete window.__ceRichExport;`)
cdp.close()

const escapeHtml = s => String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

const exportDate = new Date().toISOString().slice(0, 19).replace('T', ' ') + ' UTC'
const initialTheme = (meta.htmlTheme === 'dark' || meta.htmlClass.includes('dark')) ? 'dark' : 'light'
const cleanedHtmlClass = meta.htmlClass
    .split(/\s+/)
    .filter(c => c && c !== 'dark' && c !== 'light')
    .concat(initialTheme)
    .join(' ')

const htmlDoc = `<!DOCTYPE html>
<html lang="en" class="${escapeHtml(cleanedHtmlClass)}" data-theme="${initialTheme}" style="${escapeHtml(meta.htmlStyle)}">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(meta.title)}</title>
<style>
${meta.css}
</style>
<style>
/* Clean standalone layout & theme toggle overrides for offline viewing */
html, body {
    height: auto !important;
    min-height: 100% !important;
    overflow: auto !important;
    position: static !important;
}
html[data-theme="dark"], html[data-theme="dark"] body {
    color-scheme: dark;
    background: #212121 !important;
    color: #ececec !important;
}
html[data-theme="light"], html[data-theme="light"] body {
    color-scheme: light;
    background: #ffffff !important;
    color: #0d0d0d !important;
}
.ce-rich-shell {
    max-width: 840px;
    margin: 0 auto;
    padding: 32px 24px 96px;
}
.ce-rich-header {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
    padding-bottom: 16px;
    margin-bottom: 28px;
}
html[data-theme="dark"] .ce-rich-header {
    border-bottom: 1px solid rgba(255, 255, 255, 0.12);
}
html[data-theme="light"] .ce-rich-header {
    border-bottom: 1px solid rgba(0, 0, 0, 0.1);
}
.ce-rich-header h1 {
    font-size: 1.75rem;
    font-weight: 700;
    margin: 0 0 6px;
    line-height: 1.25;
}
.ce-rich-meta {
    font-size: 0.85rem;
    opacity: 0.65;
}
.ce-theme-toggle {
    position: sticky;
    top: 16px;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 7px 14px;
    border-radius: 999px;
    font-size: 0.85rem;
    font-weight: 500;
    line-height: 1;
    cursor: pointer;
    transition: background-color 0.15s ease, border-color 0.15s ease, opacity 0.15s ease;
}
html[data-theme="dark"] .ce-theme-toggle {
    background: rgba(255, 255, 255, 0.08);
    color: #ececec;
    border: 1px solid rgba(255, 255, 255, 0.18);
}
html[data-theme="dark"] .ce-theme-toggle:hover {
    background: rgba(255, 255, 255, 0.15);
}
html[data-theme="light"] .ce-theme-toggle {
    background: rgba(0, 0, 0, 0.05);
    color: #0d0d0d;
    border: 1px solid rgba(0, 0, 0, 0.15);
}
html[data-theme="light"] .ce-theme-toggle:hover {
    background: rgba(0, 0, 0, 0.1);
}
.ce-rich-turn {
    margin-bottom: 28px;
}
.ce-rich-turn img[src^="data:image/svg"] {
    max-width: 100%;
    height: auto;
    display: block;
}
.ce-rich-turn img {
    max-width: 100%;
    height: auto;
}
@media print {
    .ce-theme-toggle { display: none !important; }
}
</style>
</head>
<body class="${escapeHtml(meta.bodyClass)}">
<div class="ce-rich-shell">
    <header class="ce-rich-header">
        <div>
            <h1>${escapeHtml(meta.title)}</h1>
            <div class="ce-rich-meta">Exported ${escapeHtml(exportDate)} &middot; ${meta.capturedCount} turns &middot; ${meta.totalSvgs} SVG graphics &middot; ${meta.totalImgs} images</div>
        </div>
        <button type="button" id="ce-theme-toggle" class="ce-theme-toggle" aria-label="Toggle Light/Dark Theme"></button>
    </header>
    <main>
${turns.map(t => `        <section class="ce-rich-turn" data-turn-id="${escapeHtml(t.id)}">\n${t.html}\n        </section>`).join('\n')}
    </main>
</div>
<script>
(() => {
    const root = document.documentElement;
    const btn = document.getElementById('ce-theme-toggle');
    const syncSvgColor = (img, theme) => {
        if (!img.dataset.ceOrigSrc) img.dataset.ceOrigSrc = img.getAttribute('src') || '';
        const src = img.dataset.ceOrigSrc;
        const comma = src.indexOf(',');
        if (comma === -1) return;
        const prefix = src.slice(0, comma + 1);
        let svg;
        try { svg = decodeURIComponent(src.slice(comma + 1)); } catch { return; }
        const target = theme === 'dark' ? 'rgb(236, 236, 236)' : 'rgb(13, 13, 13)';
        const updated = svg.replace(/^(<svg\\b[^>]*?\\bstyle="[^"]*?\\bcolor\\s*:\\s*)rgb\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)\\s*\\)/i, (m, head, r, g, b) => {
            const R = +r, G = +g, B = +b;
            const neutral = Math.max(R, G, B) - Math.min(R, G, B) <= 25;
            const lum = 0.299 * R + 0.587 * G + 0.114 * B;
            if (!neutral) return m;
            if (theme === 'dark' && lum < 90) return head + target;
            if (theme === 'light' && lum > 165) return head + target;
            return m;
        });
        img.setAttribute('src', prefix + encodeURIComponent(updated));
    };
    const applyTheme = (theme) => {
        const isDark = theme === 'dark';
        root.setAttribute('data-theme', theme);
        root.classList.toggle('dark', isDark);
        root.classList.toggle('light', !isDark);
        document.querySelectorAll('main [data-theme]').forEach(el => el.setAttribute('data-theme', theme));
        document.querySelectorAll('main img[src^="data:image/svg+xml"]').forEach(img => syncSvgColor(img, theme));
        if (btn) {
            btn.textContent = isDark ? '☀ Light' : '☾ Dark';
            btn.setAttribute('aria-pressed', String(isDark));
        }
    };
    applyTheme(root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
    if (btn) {
        btn.addEventListener('click', () => {
            applyTheme(root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
        });
    }
})();
</script>
</body>
</html>
`

mkdirSync(outDir, { recursive: true })
const baseName = `ChatGPT-${sanitize(meta.title)}`
let target = join(outDir, `${baseName}.html`)
if (!overwrite) {
    for (let n = 1; existsSync(target); n++) {
        target = join(outDir, `${baseName}-${n}.html`)
    }
}
writeFileSync(target, htmlDoc, 'utf8')

const sizeMB = (Buffer.byteLength(htmlDoc, 'utf8') / 1024 / 1024).toFixed(2)
console.log(`saved ${target} (${sizeMB}MB)`)
console.log(`turns: ${meta.capturedCount}/${meta.expectedCount} | svgs: ${meta.totalSvgs}/${meta.expectedSvgs} | images: ${meta.totalImgs}`)
if (meta.missing.length) {
    console.log(`unmatched sub-message ids (typically preambles inside captured turns): ${meta.missing.join(', ')}`)
}

const allRasterImgs = turns.flatMap(t => t.rasterImgs || [])
const shouldExtract = extractMode === 'always' || (extractMode === 'auto' && (meta.totalSvgs > 0 || allRasterImgs.length > 0))
if (shouldExtract && (meta.totalSvgs > 0 || allRasterImgs.length > 0)) {
    const gfxDir = join(outDir, `${baseName}-graphics`)
    mkdirSync(gfxDir, { recursive: true })
    let svgCount = 0
    for (const turn of turns) {
        for (const dataUrl of turn.svgs) {
            svgCount++
            const comma = dataUrl.indexOf(',')
            const raw = comma === -1 ? '' : decodeURIComponent(dataUrl.slice(comma + 1))
            const svgPath = join(gfxDir, `${String(svgCount).padStart(2, '0')}.svg`)
            writeFileSync(svgPath, raw, 'utf8')
        }
    }
    let rasterCount = 0
    const seenRaster = new Set()
    for (const dataUrl of allRasterImgs) {
        const m = dataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/)
        if (!m) continue
        const sig = `${m[1]}:${m[2].length}:${m[2].slice(0, 64)}`
        if (seenRaster.has(sig)) continue
        seenRaster.add(sig)
        rasterCount++
        const ext = m[1].replace('jpeg', 'jpg').replace('svg+xml', 'svg')
        const imgPath = join(gfxDir, `image-${String(rasterCount).padStart(2, '0')}.${ext}`)
        writeFileSync(imgPath, Buffer.from(m[2], 'base64'))
    }
    console.log(`extracted ${svgCount} standalone SVGs and ${rasterCount} standalone raster images to ${gfxDir}`)
}

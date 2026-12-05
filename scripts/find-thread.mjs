// Search ChatGPT conversations by title/keyword using the logged-in Chrome tab,
// and optionally navigate directly to the best matching conversation.
//
// Usage:
//   node scripts/find-thread.mjs "<query>" [--open] [--limit 10]
//   node scripts/find-thread.mjs --recent [--limit 15]

import { connect } from './cdp.mjs'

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

const openMatch = takeFlag('--open')
const recentOnly = takeFlag('--recent')
const limit = Number(takeOption('--limit', 10))
const query = args.join(' ').trim()

if (!recentOnly && !query) {
    console.error('Usage: node scripts/find-thread.mjs "<query>" [--open] [--limit 10]')
    console.error('       node scripts/find-thread.mjs --recent [--limit 15]')
    process.exit(1)
}

const cdp = await connect()
try {
    const hits = await cdp.run(`
        const query = ${JSON.stringify(query)};
        const recentOnly = ${JSON.stringify(recentOnly)};
        const limit = ${JSON.stringify(limit)};
        const session = await fetch('/api/auth/session').then(r => r.json());
        if (!session?.accessToken) throw new Error('Not signed in to ChatGPT in the CDP Chrome tab.');
        const headers = { Authorization: 'Bearer ' + session.accessToken };

        if (recentOnly) {
            const data = await fetch('/backend-api/conversations?offset=0&limit=' + limit + '&order=updated', { headers }).then(r => r.json());
            return (data.items || []).map(x => ({ id: x.id, title: x.title, archived: !!x.is_archived }));
        }

        const qLower = query.toLowerCase();
        const [searchRes, recentRes] = await Promise.all([
            fetch('/backend-api/conversations/search?query=' + encodeURIComponent(query), { headers }).then(r => r.json()).catch(() => ({ items: [] })),
            fetch('/backend-api/conversations?offset=0&limit=100&order=updated', { headers }).then(r => r.json()).catch(() => ({ items: [] })),
        ]);

        const byId = new Map();
        for (const item of (recentRes.items || [])) {
            byId.set(item.id, { id: item.id, title: item.title || '', archived: !!item.is_archived });
        }
        for (const item of (searchRes.items || [])) {
            const id = item.conversation_id || item.id;
            if (id && !byId.has(id)) {
                byId.set(id, { id, title: item.title || '', archived: !!item.is_archived });
            }
        }

        const score = (title) => {
            const t = title.toLowerCase().trim();
            if (t === qLower) return 100;
            if (t.startsWith(qLower)) return 80;
            if (t.includes(qLower)) return 60;
            const words = qLower.split(/\\s+/).filter(Boolean);
            const matched = words.filter(w => t.includes(w)).length;
            return matched > 0 ? Math.round((matched / words.length) * 40) : 0;
        };

        return [...byId.values()]
            .map(x => ({ ...x, score: score(x.title) }))
            .sort((a, b) => b.score - a.score)
            .slice(0, limit);
    `)

    if (!hits.length) {
        console.error(`No conversations found${query ? ` matching "${query}"` : ''}.`)
        process.exitCode = 1
    }
    else if (openMatch) {
        const best = hits[0]
        await cdp.send('Page.bringToFront')
        await cdp.run(`location.href = '/c/${best.id}';`)
        for (let i = 0; i < 30; i++) {
            await new Promise(r => setTimeout(r, 400))
            const ready = await cdp.run(`
                return location.pathname.includes(${JSON.stringify(best.id)})
                    && document.readyState === 'complete'
                    && document.querySelectorAll('[data-talvt-turn-state]').length > 0;
            `).catch(() => false)
            if (ready) break
        }
        console.log(JSON.stringify({ opened: best, url: `https://chatgpt.com/c/${best.id}` }, null, 2))
    }
    else {
        console.log(JSON.stringify(hits, null, 2))
    }
}
finally {
    cdp.close()
}

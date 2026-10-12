import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import type { Hono } from 'hono'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json', '.map': 'application/json',
}

/**
 * Serves the built web app (and the admin console under /admin) from this same service, so the
 * deployed app is one origin: no CORS, and streamed responses (chat) are not buffered by a proxy.
 * Unknown paths get the app's index.html (client-side routing); /api never falls through to it.
 */
export function mountWebApps(app: Hono<any>, o: { webDir?: string | undefined; adminDir?: string | undefined }) {
  const sites = [
    ...(o.adminDir ? [{ prefix: '/admin', dir: path.resolve(o.adminDir) }] : []),
    ...(o.webDir ? [{ prefix: '', dir: path.resolve(o.webDir) }] : []),
  ]
  if (sites.length === 0) return
  app.get('*', async (c) => {
    const url = new URL(c.req.url)
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return c.json({ error: 'not found' }, 404)
    const site = sites.find((s) => s.prefix === '' || url.pathname === s.prefix || url.pathname.startsWith(`${s.prefix}/`))
    if (!site) return c.notFound()
    let rel: string
    try { rel = decodeURIComponent(url.pathname.slice(site.prefix.length)) } catch { return c.text('bad path', 400) }
    const file = path.resolve(site.dir, `.${path.posix.normalize(`/${rel}`)}`)
    // Never outside the site's folder
    if (file !== site.dir && !file.startsWith(site.dir + path.sep)) return c.text('not found', 404)
    const found = await stat(file).then((s) => (s.isFile() ? file : null), () => null)
    const target = found ?? (path.extname(rel) ? null : path.join(site.dir, 'index.html'))
    if (!target) return c.text('not found', 404)
    const body = await readFile(target)
    const ext = path.extname(target)
    const headers: Record<string, string> = { 'content-type': TYPES[ext] ?? 'application/octet-stream' }
    if (ext === '.html') {
      headers['cache-control'] = 'no-cache'
      // Google and Firebase sign-in use popups that must be able to report back to this page
      headers['cross-origin-opener-policy'] = 'same-origin-allow-popups'
    } else if (/[.-][A-Za-z0-9_-]{8,}\.(js|css|woff2|svg|png|webp)$/.test(target)) {
      headers['cache-control'] = 'public, max-age=31536000, immutable'
    } else {
      headers['cache-control'] = 'public, max-age=300'
    }
    return c.body(body, 200, headers)
  })
}

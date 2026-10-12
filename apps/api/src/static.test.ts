import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { mountWebApps } from './static'

describe('mountWebApps', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'web-'))
  const web = path.join(root, 'web'), admin = path.join(root, 'admin')
  mkdirSync(path.join(web, 'assets'), { recursive: true }); mkdirSync(admin)
  writeFileSync(path.join(web, 'index.html'), '<html>app</html>')
  writeFileSync(path.join(web, 'assets', 'index-AbCd1234.js'), 'console.log(1)')
  writeFileSync(path.join(admin, 'index.html'), '<html>admin</html>')
  writeFileSync(path.join(root, 'secret.txt'), 'nope')
  const app = new Hono()
  app.get('/api/real', (c) => c.json({ ok: true }))
  mountWebApps(app, { webDir: web, adminDir: admin })
  const get = (p: string) => app.fetch(new Request(`http://x${p}`))

  it('serves files, falls back to index.html for app routes, and caches hashed assets', async () => {
    expect(await (await get('/')).text()).toBe('<html>app</html>')
    const deep = await get('/settings')
    expect(await deep.text()).toBe('<html>app</html>')
    expect(deep.headers.get('cross-origin-opener-policy')).toBe('same-origin-allow-popups')
    const asset = await get('/assets/index-AbCd1234.js')
    expect(asset.headers.get('cache-control')).toContain('immutable')
    expect(asset.headers.get('content-type')).toContain('javascript')
    expect(await (await get('/admin/users')).text()).toBe('<html>admin</html>')
  })

  it('never serves outside the folder and never swallows /api', async () => {
    for (const p of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt', '/admin/../../secret.txt']) {
      const r = await get(p)
      expect(await r.text()).not.toContain('nope')
    }
    expect((await get('/api/missing')).status).toBe(404)
    expect(await (await get('/api/missing')).json()).toEqual({ error: 'not found' })
    expect(await (await get('/api/real')).json()).toEqual({ ok: true })
    expect((await get('/missing.js')).status).toBe(404)
  })
})

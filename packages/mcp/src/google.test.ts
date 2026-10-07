import { describe, expect, it } from 'vitest'
import { GOOGLE_SCOPES, exchangeGoogleCode, googleAccessToken, googleAuthUrl, pkcePair, saveGoogleTokens } from './google'
import { MemoryVault } from './vault'

const cfg = { clientId: 'cid', clientSecret: 'secret' }
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })

describe('asGoogleAccount', () => {
  it('opens Google links as the given account and leaves others alone', async () => {
    const { asGoogleAccount } = await import('./google')
    expect(asGoogleAccount('https://meet.google.com/eer-xvdt-cmx', 'pat@work.test')).toBe('https://meet.google.com/eer-xvdt-cmx?authuser=pat%40work.test')
    expect(asGoogleAccount('https://calendar.google.com/calendar/event?eid=abc', 'pat@work.test')).toContain('eid=abc&authuser=pat%40work.test')
    expect(asGoogleAccount('https://mail.google.com/mail/?authuser=old%40x.test#all/T', 'pat@work.test')).toBe('https://mail.google.com/mail/?authuser=pat%40work.test#all/T')
    expect(asGoogleAccount('https://us02web.zoom.us/j/123', 'pat@work.test')).toBe('https://us02web.zoom.us/j/123')
    expect(asGoogleAccount('https://evil.example/meet.google.com', 'pat@work.test')).toBe('https://evil.example/meet.google.com')
    expect(asGoogleAccount('https://meet.google.com/x', 'patrick.hoeffel@delectableai.com')).toContain('authuser=patrick.hoeffel%40delectableai.com')
    expect(asGoogleAccount('https://meet.google.com/x', 'not-an-email')).toBe('https://meet.google.com/x')
    expect(asGoogleAccount(null, 'pat@work.test')).toBeNull()
  })
})

describe('Google sign-in', () => {
  it('asks for offline access, PKCE and an account chooser', () => {
    const { challenge } = pkcePair()
    const u = new URL(googleAuthUrl(cfg, { slug: 'gmail', redirectUri: 'http://localhost:4017/api/setup/google/callback', state: 's1', codeChallenge: challenge, loginHint: 'a@x.test' }))
    expect(u.searchParams.get('access_type')).toBe('offline')
    expect(u.searchParams.get('prompt')).toBe('consent select_account')
    expect(u.searchParams.get('code_challenge_method')).toBe('S256')
    expect(u.searchParams.get('login_hint')).toBe('a@x.test')
    expect(u.searchParams.get('scope')!.split(' ')).toEqual(expect.arrayContaining([...GOOGLE_SCOPES.gmail!, 'email']))
  })

  it('exchanges the code and records which account signed in', async () => {
    const t = await exchangeGoogleCode(cfg, {
      code: 'c', codeVerifier: 'v', redirectUri: 'r',
      fetchFn: async (url) => (String(url).includes('userinfo') ? json({ email: 'pat@x.test' }) : json({ access_token: 'a1', refresh_token: 'r1', expires_in: 3600, scope: 'x', token_type: 'Bearer' })),
    })
    expect(t).toMatchObject({ access_token: 'a1', refresh_token: 'r1', email: 'pat@x.test' })
  })

  it('refuses a sign-in that returns no refresh token', async () => {
    await expect(exchangeGoogleCode(cfg, { code: 'c', codeVerifier: 'v', redirectUri: 'r', fetchFn: async () => json({ access_token: 'a', expires_in: 1, scope: '', token_type: 'Bearer' }) })).rejects.toThrow(/refresh token/)
  })

  it('reuses a fresh token and refreshes one about to expire', async () => {
    const vault = new MemoryVault()
    let refreshes = 0
    const fetchFn = async () => { refreshes++; return json({ access_token: 'new', expires_in: 3600, scope: 'x', token_type: 'Bearer' }) }
    await saveGoogleTokens(vault, 'u', 's', { access_token: 'old', refresh_token: 'r', expires_at: Date.now() + 3_600_000, scope: 'x', email: 'e' })
    expect(await googleAccessToken(vault, 'u', 's', { config: cfg, fetchFn })).toBe('old')
    await saveGoogleTokens(vault, 'u', 's', { access_token: 'old', refresh_token: 'r', expires_at: Date.now() + 10_000, scope: 'x', email: 'e' })
    expect(await googleAccessToken(vault, 'u', 's', { config: cfg, fetchFn })).toBe('new')
    expect(refreshes).toBe(1)
    expect(await googleAccessToken(vault, 'u', 's', { config: cfg, fetchFn })).toBe('new')
  })

  it('reports a revoked or expired sign-in clearly', async () => {
    const vault = new MemoryVault()
    await saveGoogleTokens(vault, 'u', 's', { access_token: 'old', refresh_token: 'r', expires_at: 0, scope: 'x', email: 'e' })
    await expect(googleAccessToken(vault, 'u', 's', { config: cfg, fetchFn: async () => json({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400) })).rejects.toThrow(/invalid_grant/)
  })
})

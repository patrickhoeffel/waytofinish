import { describe, expect, it } from 'vitest'
import { chatViaRest } from './chat-rest'

const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } })

describe('Chat REST fallback', () => {
  it('reads recently active spaces since the cursor', async () => {
    const urls: string[] = []
    const fetchFn = async (input: string | URL) => {
      const url = new URL(input.toString())
      urls.push(url.toString())
      if (url.pathname === '/v1/spaces') {
        return json({ spaces: [
          { name: 'spaces/AAA', displayName: 'Launch', spaceType: 'SPACE', lastActiveTime: '2026-10-04T09:00:00Z' },
          { name: 'spaces/OLD', displayName: 'Old', spaceType: 'SPACE', lastActiveTime: '2026-01-01T00:00:00Z' },
          { name: '../evil', spaceType: 'SPACE' },
        ] })
      }
      return json({ messages: [{ name: 'spaces/AAA/messages/1', text: 'I will draft the brief by Tuesday', createTime: '2026-10-04T09:00:00Z', sender: { name: 'users/42' } }] })
    }
    const items = await chatViaRest({ token: 't', since: new Date('2026-10-03T00:00:00Z'), max: 25, fetchFn })
    const messageCalls = urls.filter((u) => u.includes('/messages'))
    expect(messageCalls).toHaveLength(1)
    expect(new URL(messageCalls[0]!).searchParams.get('filter')).toBe('createTime > "2026-10-03T00:00:00.000Z"')
    expect(items[0]).toMatchObject({ externalId: 'spaces/AAA/messages/1', externalUrl: 'https://chat.google.com/room/AAA' })
    expect(items[0]!.text).toContain('Space: Launch\nFrom: users/42')
  })
})

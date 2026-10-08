import { eq } from 'drizzle-orm'
import { Hono } from 'hono'
import { zValidator } from '@hono/zod-validator'
import { z } from 'zod'
import { AddLinkedTask, AddMessageTask, FollowupsFromNotes, ImportThread, type MailSearchHit, SendReply, SourceGrouping, mcpServers, users, type Conversation, type FollowupsResult } from '@weftotum/schema'
import { catalogEntry, chatConversation, gmailConversation, gmailThreadItem, googleAccessToken, loadGoogleTokens, searchGmail, sendChatReply, sendGmailReply } from '@weftotum/mcp'
import { CommitmentExtractor, MIN_CONFIDENCE, PRIORITY_VALUE, ReplyDrafter, proposeFollowups } from '@weftotum/agents'
import type { Deps } from '../deps'
import type { AppEnv } from '../auth/middleware'

/**
 * The three-column workspace: source groupings (left), target groupings and task context (right),
 * and live conversations with replies the user writes and sends.
 */
export function workspaceRoutes(deps: Deps) {
  const groupBy = zValidator('query', z.object({ groupBy: SourceGrouping.default('system') }))

  /** Message node, its connection, and a Google access token for it. */
  async function resolve(userId: string, messageId: string) {
    const message = await deps.graphFor(userId).getMessage(messageId)
    if (!message) return { error: 'message not found' as const, status: 404 as const }
    const serverId = message.props.serverId
    const [server] = serverId ? await deps.db.select().from(mcpServers).where(eq(mcpServers.id, serverId)).limit(1) : []
    if (!server || server.userId !== userId) return { error: 'the connection for this message was removed' as const, status: 404 as const }
    const token = await googleAccessToken(deps.vault, userId, server.id)
    const account = (await loadGoogleTokens(deps.vault, userId, server.id))?.email
    if (!token || !account) return { error: 'this connection needs to sign in again' as const, status: 409 as const }
    return { message, server, token, account }
  }

  async function conversation(r: Exclude<Awaited<ReturnType<typeof resolve>>, { error: string }>): Promise<Conversation | null> {
    const system = { slug: r.server.catalogSlug ?? 'custom', label: r.server.label }
    if (r.server.catalogSlug === 'gmail') {
      const conv = await gmailConversation({ token: r.token, threadId: r.message.props.threadKey, account: r.account })
      return { system, title: conv.subject || r.message.title, url: r.message.props.url, entries: conv.entries, replyTo: conv.reply?.to ?? null, warning: conv.warning }
    }
    if (r.server.catalogSlug === 'google-chat') {
      const conv = await chatConversation({ token: r.token, messageName: r.message.props.externalId })
      return { system, title: conv.title, url: r.message.props.url, entries: conv.entries, replyTo: conv.title }
    }
    return null
  }

  return new Hono<AppEnv>()
    .get('/sources', groupBy, async (c) => c.json(await deps.graphFor(c.get('user').id).groupSources(c.req.valid('query').groupBy)))
    .get('/targets', groupBy, async (c) => c.json(await deps.graphFor(c.get('user').id).groupTargets(c.req.valid('query').groupBy)))
    .get('/tasks/:id', async (c) => {
      const ctx = await deps.graphFor(c.get('user').id).taskContext(c.req.param('id'))
      return ctx ? c.json(ctx) : c.json({ error: 'not found' }, 404)
    })
    /** Adds a prep or follow-up task linked to the meeting behind this task. */
    .post('/tasks/:id/linked', zValidator('json', AddLinkedTask), async (c) => {
      const body = c.req.valid('json')
      const created = await deps.graphFor(c.get('user').id).addLinkedTask(c.req.param('id'), body.kind, body.title)
      return created ? c.json(created, 201) : c.json({ error: 'this task is not linked to a meeting' }, 404)
    })
    /**
     * The meeting follow-up agent: paste a transcript, notes, or instructions for the meeting behind
     * this task, and get proposed follow-ups linked to it.
     */
    .post('/tasks/:id/followups-from-notes', zValidator('json', FollowupsFromNotes), async (c) => {
      const user = c.get('user')
      const graph = deps.graphFor(user.id)
      const ctx = await graph.taskContext(c.req.param('id'))
      if (!ctx?.meeting) return c.json({ error: 'this task is not linked to a meeting' }, 404)
      let extractor: Pick<CommitmentExtractor, 'extract'>
      try {
        extractor = deps.extractor ?? new CommitmentExtractor(process.env.WEFTOTUM_EXTRACTION_MODEL ? { model: process.env.WEFTOTUM_EXTRACTION_MODEL } : {})
      } catch (err) {
        return c.json({ error: `The follow-up agent needs Anthropic credentials: ${err instanceof Error ? err.message : String(err)}` }, 503)
      }
      const [u] = await deps.db.select().from(users).where(eq(users.id, user.id)).limit(1)
      try {
        const r = await proposeFollowups({
          graph,
          extractor,
          user: { name: u?.displayName ?? null, email: u?.email ?? user.email, timezone: u?.timezone ?? 'UTC' },
          taskId: c.req.param('id'),
          notes: c.req.valid('json').notes,
        })
        if (!r.ok) {
          if (r.reason === 'not_a_meeting') return c.json({ error: 'this task is not linked to a meeting' }, 404)
          return c.json({ error: r.reason === 'too_long' ? 'Those notes are too long to read in one go.' : r.reason === 'refused' ? 'The model declined to read these notes.' : 'The follow-up agent could not read these notes.' }, 422)
        }
        await deps.audit(user.id, 'agent:meeting-followup', 'meeting.followups.proposed', ctx.meeting.eventId, { count: r.created.length })
        const view: FollowupsResult = { created: r.created }
        return c.json(view, 201)
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 502)
      }
    })
    .get('/messages/:id/conversation', async (c) => {
      const r = await resolve(c.get('user').id, c.req.param('id'))
      if ('error' in r) return c.json({ error: r.error }, r.status)
      try {
        const view = await conversation(r)
        if (!view) return c.json({ error: `conversations are not available for ${catalogEntry(r.server.catalogSlug ?? '')?.name ?? 'this connector'} yet` }, 501)
        return c.json(view)
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 502)
      }
    })
    /** Search every connected Gmail account (all mail, Gmail query syntax), not just what has synced. */
    .get('/search/mail', zValidator('query', z.object({ q: z.string().trim().min(2).max(300) })), async (c) => {
      const user = c.get('user')
      const { q } = c.req.valid('query')
      const graph = deps.graphFor(user.id)
      const conns = (await deps.db.select().from(mcpServers).where(eq(mcpServers.userId, user.id))).filter((s) => s.catalogSlug === 'gmail' && s.status === 'connected')
      const hits: MailSearchHit[] = []
      const errors: { account: string; error: string }[] = []
      await Promise.all(conns.map(async (s) => {
        try {
          const token = await googleAccessToken(deps.vault, user.id, s.id)
          if (!token) throw new Error('needs to sign in again')
          for (const h of await searchGmail({ token, query: q, max: 10 })) {
            hits.push({ ...h, serverId: s.id, account: s.label, messageId: await graph.findMessageByThread(s.id, h.threadId) })
          }
        } catch (err) { errors.push({ account: s.label, error: err instanceof Error ? err.message : String(err) }) }
      }))
      hits.sort((a, b) => b.date.localeCompare(a.date))
      return c.json({ hits, errors })
    })
    /** Bring one Gmail thread into Weftotum (as a message) so it can be linked or turned into tasks. */
    .post('/import/mail', zValidator('json', ImportThread), async (c) => {
      const user = c.get('user')
      const { serverId, threadId } = c.req.valid('json')
      const [s] = await deps.db.select().from(mcpServers).where(eq(mcpServers.id, serverId)).limit(1)
      if (!s || s.userId !== user.id || s.catalogSlug !== 'gmail') return c.json({ error: 'Gmail connection not found' }, 404)
      const graph = deps.graphFor(user.id)
      const existing = await graph.findMessageByThread(s.id, threadId)
      if (existing) return c.json({ messageId: existing })
      const token = await googleAccessToken(deps.vault, user.id, s.id)
      if (!token) return c.json({ error: 'this connection needs to sign in again' }, 409)
      try {
        const item = await gmailThreadItem({ token, threadId, account: s.label })
        if (!item?.meta) return c.json({ error: 'thread is empty' }, 404)
        const messageId = await graph.upsertMessage({
          serverId: s.id, source: 'gmail', threadKey: item.meta.threadKey, externalId: item.externalId, observedAt: item.observedAt,
          url: item.externalUrl, subject: item.meta.subject, from: item.meta.from, snippet: item.meta.snippet,
        })
        await deps.audit(user.id, 'user', 'message.imported', messageId, { threadId })
        return c.json({ messageId }, 201)
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 502)
      }
    })
    /** Link related messages to meetings now (also runs after every sync). */
    .post('/context/relink', async (c) => c.json({ linked: await deps.graphFor(c.get('user').id).autoLinkContext() }))
    /** Meetings this message is linked to, likely ones, and upcoming meetings to pick from. */
    .get('/messages/:id/meetings', async (c) => {
      const r = await deps.graphFor(c.get('user').id).meetingsForMessage(c.req.param('id'))
      return r ? c.json(r) : c.json({ error: 'message not found' }, 404)
    })
    .put('/messages/:id/meetings/:meetingId', async (c) => {
      const user = c.get('user')
      const ok = await deps.graphFor(user.id).linkMessageToMeeting(c.req.param('id'), c.req.param('meetingId'))
      if (!ok) return c.json({ error: 'message or meeting not found' }, 404)
      await deps.audit(user.id, 'user', 'message.meeting.linked', c.req.param('id'), { meeting: c.req.param('meetingId') })
      return c.json({ ok: true as const })
    })
    .delete('/messages/:id/meetings/:meetingId', async (c) => {
      const user = c.get('user')
      const ok = await deps.graphFor(user.id).unlinkMessageFromMeeting(c.req.param('id'), c.req.param('meetingId'))
      return ok ? c.json({ ok: true as const }) : c.json({ error: 'not found' }, 404)
    })
    /** Messages linked to a meeting (event or meeting-task id), likely ones, and recent ones to pick from. */
    .get('/meetings/:id/messages', async (c) => {
      const r = await deps.graphFor(c.get('user').id).messagesForMeeting(c.req.param('id'))
      return r ? c.json(r) : c.json({ error: 'meeting not found' }, 404)
    })
    /** Tasks that came from, or follow up, this message. */
    .get('/messages/:id/tasks', async (c) => c.json(await deps.graphFor(c.get('user').id).tasksForMessage(c.req.param('id'))))
    /** Attach a follow-up task to a message and schedule it. */
    .post('/messages/:id/tasks', zValidator('json', AddMessageTask), async (c) => {
      const user = c.get('user')
      const body = c.req.valid('json')
      const created = await deps.graphFor(user.id).addMessageTask(c.req.param('id'), {
        ...(body.title ? { title: body.title } : {}),
        ...(body.dueAt !== undefined ? { dueAt: body.dueAt } : {}),
        ...(body.summary !== undefined ? { summary: body.summary } : {}),
        ...(body.priority !== undefined ? { priority: body.priority } : {}),
      })
      if (!created) return c.json({ error: 'message not found' }, 404)
      await deps.audit(user.id, 'user', 'message.task.added', c.req.param('id'), { taskId: created.id })
      return c.json(created, 201)
    })
    /**
     * Read the whole thread again and propose any tasks the first pass missed. Proposals only;
     * the user accepts or dismisses them. Skips titles the message already has a task for.
     */
    .post('/messages/:id/find-tasks', async (c) => {
      const user = c.get('user')
      const r = await resolve(user.id, c.req.param('id'))
      if ('error' in r) return c.json({ error: r.error }, r.status)
      let extractor: Pick<CommitmentExtractor, 'extract'>
      try {
        extractor = deps.extractor ?? new CommitmentExtractor(process.env.WEFTOTUM_EXTRACTION_MODEL ? { model: process.env.WEFTOTUM_EXTRACTION_MODEL } : {})
      } catch (err) {
        return c.json({ error: `The extractor needs Anthropic credentials: ${err instanceof Error ? err.message : String(err)}` }, 503)
      }
      try {
        const conv = await conversation(r)
        if (!conv) return c.json({ error: 'not available for this connector yet' }, 501)
        const graph = deps.graphFor(user.id)
        const [u] = await deps.db.select().from(users).where(eq(users.id, user.id)).limit(1)
        const text = conv.entries.filter((e) => !e.system).map((e) => `${e.mine ? `Me (${r.account})` : e.from} — ${e.at}\n${e.body}`).join('\n\n---\n\n')
        const result = await extractor.extract({
          user: { name: u?.displayName ?? null, email: r.account, timezone: u?.timezone ?? 'UTC' },
          source: conv.system.slug,
          observedAt: conv.entries.at(-1)?.at ?? new Date().toISOString(),
          text: `Subject: ${conv.title}\n\n${text}`,
          knownProjects: await graph.projectNames(),
        })
        if (!result.ok) return c.json({ error: result.reason === 'refused' ? 'The model declined to read this thread.' : `Could not read the thread (${result.reason}).` }, 422)
        const have = new Set((await graph.tasksForMessage(r.message.id)).map((t) => t.title.trim().toLowerCase()))
        const created = []
        for (const x of result.commitments.filter((x) => x.confidence >= MIN_CONFIDENCE && !have.has(x.title.trim().toLowerCase()))) {
          const t = await graph.addMessageTask(r.message.id, {
            title: x.title, dueAt: x.due_at, summary: x.summary, priority: PRIORITY_VALUE[x.priority], proposed: true,
            props: { direction: x.direction, confidence: x.confidence, evidence: x.evidence, extractedBy: 'find-tasks' },
          })
          if (!t) continue
          if (x.counterpart_name || x.counterpart_email) {
            const person = await graph.findOrCreatePerson({ name: x.counterpart_name, email: x.counterpart_email })
            await graph.link(t.id, person, x.direction === 'i_owe' ? 'owed_to' : 'assigned_to')
          }
          if (x.project) await graph.link(t.id, await graph.findOrCreateProject(x.project), 'part_of')
          created.push(t)
        }
        await deps.audit(user.id, 'agent:find-tasks', 'message.tasks.proposed', r.message.id, { count: created.length })
        return c.json({ created }, 201)
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 502)
      }
    })
    /** Drafts a reply into the composer. Never sends. */
    .post('/messages/:id/draft', zValidator('json', z.object({ taskId: z.uuid().optional() })), async (c) => {
      const user = c.get('user')
      const r = await resolve(user.id, c.req.param('id'))
      if ('error' in r) return c.json({ error: r.error }, r.status)
      try {
        const conv = await conversation(r)
        if (!conv) return c.json({ error: 'drafting is not available for this connector yet' }, 501)
        const taskId = c.req.valid('json').taskId
        const task = taskId ? (await deps.graphFor(user.id).taskContext(taskId))?.task : undefined
        const [u] = await deps.db.select().from(users).where(eq(users.id, user.id)).limit(1)
        const drafter = deps.drafter ?? new ReplyDrafter(process.env.WEFTOTUM_EXTRACTION_MODEL ? { model: process.env.WEFTOTUM_EXTRACTION_MODEL } : {})
        const result = await drafter.draft({
          user: { name: u?.displayName ?? null, email: r.account },
          system: conv.system.label,
          title: conv.title,
          entries: conv.entries,
          task: task ? { title: task.title, summary: task.summary } : undefined,
        })
        if (!result.ok) return c.json({ error: result.reason === 'refused' ? 'The model declined to draft this reply.' : 'The model returned an empty draft.' }, 422)
        await deps.audit(user.id, 'agent:reply-drafter', 'message.reply.drafted', r.message.id, { chars: result.text.length })
        return c.json({ text: result.text })
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : String(err) }, 502)
      }
    })
    /** Sends the user's own reply. Only ever called from the Send button, after the user confirms. */
    .post('/messages/:id/reply', zValidator('json', SendReply), async (c) => {
      const user = c.get('user')
      const r = await resolve(user.id, c.req.param('id'))
      if ('error' in r) return c.json({ error: r.error }, r.status)
      const { body } = c.req.valid('json')
      try {
        let sent: { id: string; to: string }
        if (r.server.catalogSlug === 'gmail') sent = await sendGmailReply({ token: r.token, threadId: r.message.props.threadKey, account: r.account, body })
        else if (r.server.catalogSlug === 'google-chat') sent = await sendChatReply({ token: r.token, messageName: r.message.props.externalId, body })
        else return c.json({ error: 'replies are not available for this connector yet' }, 501)
        await deps.audit(user.id, 'user', 'message.reply.sent', r.message.id, { system: r.server.catalogSlug, account: r.account, to: sent.to, chars: body.length })
        return c.json({ ok: true, to: sent.to })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        await deps.audit(user.id, 'user', 'message.reply.failed', r.message.id, { system: r.server.catalogSlug, error: message })
        return c.json({ error: message }, 502)
      }
    })
}

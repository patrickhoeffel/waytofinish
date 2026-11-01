import type { z } from 'zod'
import {
  AddMcpServer, AdminUserView, AuditEventView, AuthorizeResult, CatalogEntry, CommitmentView, ConnectorHealth,
  CreateCommitment, McpServerView, SetCredential, SetToolPolicy, SyncAllResult, SyncResult, SyncStatus, UpdateCommitment, UserPreferences, type UpdatePreferences, MeView, MeUsage, AdminUsageView, InviteView, AccessCode, ChatThreadView, ChatMessageView, ChatMemoryView, type ChatEvent, ProjectView, type CreateProject, type UpdateProject, TodoView, type HandleTodo, TaskboardView, TaskboardOptions, type CreateTaskboard, type UpdateTaskboard, type TaskboardRules,
  AiSettingsView, LlmKeyCheck, type LlmProviderId, type LlmTierModels,
  CalendarWindow, Conversation, DocumentView, DraftReply, FollowupsResult, MailSearchResult, MeetingMessages, MessageMeetings, SenderView, TagView, TriageRunResult, type Tier, SourceGroup, TargetGroup, TaskContext, type SourceGrouping,
} from '@weftotum/schema'

/**
 * Typed API client shared by web, mobile, desktop and admin. Responses are validated against the
 * same zod contracts the server uses, so a drift shows up as a parse error, not a blank screen.
 */
export type TokenSource = () => Promise<string | null>

export class ApiClient {
  constructor(private readonly baseUrl: string, private readonly token: TokenSource) {}

  private async call<T>(schema: z.ZodType<T>, method: string, path: string, body?: unknown): Promise<T> {
    const token = await this.token()
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    if (res.status === 204) return schema.parse(undefined)
    const text = await res.text()
    if (!res.ok) {
      // Test and authorize report a failed handshake with a 502 but still return the row
      try { return schema.parse(JSON.parse(text)) } catch { throw new ApiError(res.status, text) }
    }
    return schema.parse(JSON.parse(text))
  }

  me = {
    /** Who you are: id (a keyed hash of your identifier), your own contact, role, mode, sign-in method */
    get: () => this.call(MeView, 'GET', '/api/me'),
    setDisplayName: (displayName: string | null) => this.call(OkSchema, 'PATCH', '/api/me', { displayName }),
    /** Deletes the account and all its data on the server. The sign-in account is deleted separately. */
    remove: () => this.call(OkSchema, 'DELETE', '/api/me'),
    /** The user's time zone, which agents use to resolve relative dates */
    setTimezone: (timezone: string) => this.call(OkSchema, 'PATCH', '/api/me', { timezone }),
    preferences: () => this.call(UserPreferences, 'GET', '/api/me/preferences'),
    /** Changes some preferences; returns all of them */
    setPreferences: (patch: UpdatePreferences) => this.call(UserPreferences, 'PATCH', '/api/me/preferences', patch),
    /** Your AI spend today and your daily allowance */
    usage: () => this.call(MeUsage, 'GET', '/api/me/usage'),
  }

  /** Settings › AI: the app's AI or your own key from Anthropic, OpenAI, Google or xAI */
  ai = {
    get: () => this.call(AiSettingsView, 'GET', '/api/ai'),
    /** Which key the agents use (null = the app's AI), and the daily cap on your own key */
    update: (patch: { active?: LlmProviderId | null; dailyLimitUsd?: number | null }) => this.call(AiSettingsView, 'PATCH', '/api/ai', patch),
    /** Checks the key with its provider and keeps it; returns the models it can use */
    saveKey: (provider: LlmProviderId, key: string) => this.call(AiSettingsView.extend({ models: zod.array(zod.string()) }), 'PUT', `/api/ai/keys/${provider}`, { key }),
    checkKey: (provider: LlmProviderId) => this.call(LlmKeyCheck, 'POST', `/api/ai/keys/${provider}/check`),
    setModels: (provider: LlmProviderId, models: LlmTierModels) => this.call(AiSettingsView, 'PATCH', `/api/ai/keys/${provider}`, models),
    removeKey: (provider: LlmProviderId) => this.call(AiSettingsView, 'DELETE', `/api/ai/keys/${provider}`),
  }

  chat = {
    threads: () => this.call(ChatThreadView.array(), 'GET', '/api/chat/threads'),
    createThread: (title?: string) => this.call(ChatThreadView, 'POST', '/api/chat/threads', title ? { title } : {}),
    deleteThread: (id: string) => this.call(OkSchema, 'DELETE', `/api/chat/threads/${id}`),
    messages: (threadId: string) => this.call(ChatMessageView.array(), 'GET', `/api/chat/threads/${threadId}/messages`),
    memories: () => this.call(ChatMemoryView.array(), 'GET', '/api/chat/memories'),
    forget: (id: string) => this.call(OkSchema, 'DELETE', `/api/chat/memories/${id}`),
    forgetAll: () => this.call(zod.object({ ok: zod.literal(true), deleted: zod.number() }), 'DELETE', '/api/chat/memories'),
    /**
     * Sends a message and calls onEvent for each event of the streamed reply. Resolves when the
     * stream ends; abort the signal to stop. A refusal before streaming (limits) throws ApiError.
     */
    send: async (threadId: string, content: string, o: { signal?: AbortSignal; onEvent: (e: ChatEvent) => void }) => {
      const token = await this.token()
      const res = await fetch(`${this.baseUrl}/api/chat/threads/${threadId}/messages`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ content }),
        ...(o.signal ? { signal: o.signal } : {}),
      })
      if (!res.ok || !res.body) throw new ApiError(res.status, await res.text())
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
      let buffer = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += value
        // Events are separated by a blank line; each has one data: line here
        let cut: number
        while ((cut = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, cut)
          buffer = buffer.slice(cut + 2)
          const data = block.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n')
          if (data) { try { o.onEvent(JSON.parse(data) as ChatEvent) } catch { /* ignore a malformed event */ } }
        }
      }
    },
  }

  todo = {
    /** The to-do list under a Taskboard lens ("all", "unsorted" or a board id), optionally one source */
    view: (o: { board?: string; source?: string } = {}) => {
      const q = new URLSearchParams({ board: o.board ?? 'all', ...(o.source ? { source: o.source } : {}) })
      return this.call(TodoView, 'GET', `/api/todo?${q}`)
    },
    /** Disposes of an item: a thread read or "no reply needed", a task or meeting done */
    handle: (id: string, as: HandleTodo['as']) => this.call(OkSchema, 'POST', `/api/todo/items/${encodeURIComponent(id)}/handle`, { as }),
    /** Puts an item back as it was before its last disposition */
    undo: (id: string) => this.call(OkSchema, 'POST', `/api/todo/items/${encodeURIComponent(id)}/undo`),
  }

  taskboards = {
    list: () => this.call(TaskboardView.array(), 'GET', '/api/taskboards'),
    options: () => this.call(TaskboardOptions, 'GET', '/api/taskboards/options'),
    create: (input: CreateTaskboard) => this.call(TaskboardView, 'POST', '/api/taskboards', input),
    update: (id: string, patch: UpdateTaskboard) => this.call(TaskboardView, 'PATCH', `/api/taskboards/${id}`, patch),
    remove: (id: string) => this.call(OkSchema, 'DELETE', `/api/taskboards/${id}`),
    /** How many to-do items these rules would show */
    preview: (rules: TaskboardRules) => this.call(zod.object({ count: zod.number() }), 'POST', '/api/taskboards/preview', { rules }),
    /** A task typed on a board joins it through the board's first project or tag */
    addTask: (id: string, title: string) => this.call(zod.object({ taskId: zod.string(), joinedBy: zod.enum(['project', 'tag']).nullable() }), 'POST', `/api/taskboards/${id}/tasks`, { title }),
  }

  projects = {
    list: () => this.call(ProjectView.array(), 'GET', '/api/projects'),
    create: (input: CreateProject) => this.call(ProjectView, 'POST', '/api/projects', input),
    /** Rename, describe, recolour, or keep an agent's project as yours */
    update: (id: string, patch: UpdateProject) => this.call(ProjectView, 'PATCH', `/api/projects/${id}`, patch),
    /** Deletes the project; its tasks stay, without a project */
    remove: (id: string) => this.call(OkSchema, 'DELETE', `/api/projects/${id}`),
    /** Moves this project's tasks into another and deletes this one */
    merge: (id: string, into: string) => this.call(ProjectView, 'POST', `/api/projects/${id}/merge`, { into }),
  }

  commitments = {
    list: () => this.call(CommitmentView.array(), 'GET', '/api/commitments'),
    completed: () => this.call(CommitmentView.array(), 'GET', '/api/commitments?status=done'),
    /** Deletes the task; a meeting also deletes its prep and follow-ups. Returns the ids removed. */
    remove: (id: string) => this.call(zod.object({ deleted: zod.array(zod.string()) }), 'DELETE', `/api/commitments/${id}`),
    create: (input: CreateCommitment) => this.call(CommitmentView, 'POST', '/api/commitments', input),
    update: (id: string, patch: UpdateCommitment) => this.call(CommitmentView, 'PATCH', `/api/commitments/${id}`, patch),
  }

  setup = {
    capabilities: () => this.call(zod.object({ google: zod.boolean() }), 'GET', '/api/setup/capabilities'),
    /** Starts Google sign-in for a new account (catalogSlug) or an existing connection (serverId). */
    googleStart: (input: { catalogSlug?: string; serverId?: string; returnTo?: string }) =>
      this.call(zod.object({ authorizationUrl: zod.string() }), 'POST', '/api/setup/google/start', input),
    sync: (id: string) => this.call(SyncResult, 'POST', `/api/setup/servers/${id}/sync`),
    catalog: () => this.call(CatalogEntry.array(), 'GET', '/api/setup/catalog'),
    servers: () => this.call(McpServerView.array(), 'GET', '/api/setup/servers'),
    addServer: (input: AddMcpServer) => this.call(McpServerView, 'POST', '/api/setup/servers', input),
    testServer: (id: string) => this.call(McpServerView, 'POST', `/api/setup/servers/${id}/test`),
    setCredential: (id: string, input: SetCredential) => this.call(OkSchema, 'PUT', `/api/setup/servers/${id}/credential`, input),
    /** Starts OAuth. If the result has authorizationUrl, send the browser there. */
    authorize: (id: string, returnTo?: string) => this.call(AuthorizeResult, 'POST', `/api/setup/servers/${id}/authorize`, returnTo ? { returnTo } : {}),
    setPolicy: (id: string, input: SetToolPolicy) => this.call(OkSchema, 'PUT', `/api/setup/servers/${id}/policies`, input),
    removeServer: (id: string) => this.call(VoidSchema, 'DELETE', `/api/setup/servers/${id}`),
  }

  workspace = {
    sources: (groupBy: SourceGrouping) => this.call(SourceGroup.array(), 'GET', `/api/workspace/sources?groupBy=${groupBy}`),
    targets: (groupBy: SourceGrouping) => this.call(TargetGroup.array(), 'GET', `/api/workspace/targets?groupBy=${groupBy}`),
    task: (id: string) => this.call(TaskContext, 'GET', `/api/workspace/tasks/${id}`),
    /** POST /api/workspace/tasks/:id/followups-from-notes — the follow-up agent proposes linked follow-ups */
    followupsFromNotes: (id: string, notes: string) => this.call(FollowupsResult, 'POST', `/api/workspace/tasks/${id}/followups-from-notes`, { notes }),
    addLinked: (id: string, kind: 'prep' | 'followup', title?: string) => this.call(CommitmentView, 'POST', `/api/workspace/tasks/${id}/linked`, title ? { kind, title } : { kind }),
    conversation: (messageId: string) => this.call(Conversation, 'GET', `/api/workspace/messages/${messageId}/conversation`),
    draft: (messageId: string, taskId?: string) => this.call(DraftReply, 'POST', `/api/workspace/messages/${messageId}/draft`, taskId ? { taskId } : {}),
    searchMail: (q: string) => this.call(MailSearchResult, 'GET', `/api/workspace/search/mail?q=${encodeURIComponent(q)}`),
    importMail: (serverId: string, threadId: string) => this.call(zod.object({ messageId: zod.string() }), 'POST', '/api/workspace/import/mail', { serverId, threadId }),
    /** Records that you opened (or un-ticked) a document; ticks its checklist item */
    markDocument: (id: string, opened: boolean) => this.call(OkSchema, 'PUT', `/api/workspace/documents/${id}/opened`, { opened }),
    /** A file attachment's bytes (sent with your credentials), for opening in a new tab */
    documentBlob: async (id: string): Promise<Blob> => {
      const token = await this.token()
      const res = await fetch(`${this.baseUrl}/api/workspace/documents/${id}/content`, { headers: token ? { authorization: `Bearer ${token}` } : {} })
      if (!res.ok) throw new ApiError(res.status, await res.text())
      return res.blob()
    },
    /** Inventory attachments and links for recent messages that predate the inventory */
    backfillInventory: () => this.call(zod.object({ messages: zod.number(), documents: zod.number(), errors: zod.array(zod.string()) }), 'POST', '/api/workspace/inventory/backfill'),
    documents: (messageId: string) => this.call(DocumentView.array(), 'GET', `/api/workspace/messages/${messageId}/documents`),
    relinkContext: () => this.call(zod.object({ linked: zod.number() }), 'POST', '/api/workspace/context/relink'),
    messageMeetings: (messageId: string) => this.call(MessageMeetings, 'GET', `/api/workspace/messages/${messageId}/meetings`),
    linkMeeting: (messageId: string, meetingId: string) => this.call(OkSchema, 'PUT', `/api/workspace/messages/${messageId}/meetings/${meetingId}`),
    unlinkMeeting: (messageId: string, meetingId: string) => this.call(OkSchema, 'DELETE', `/api/workspace/messages/${messageId}/meetings/${meetingId}`),
    meetingMessages: (meetingId: string) => this.call(MeetingMessages, 'GET', `/api/workspace/meetings/${meetingId}/messages`),
    messageTasks: (messageId: string) => this.call(CommitmentView.array(), 'GET', `/api/workspace/messages/${messageId}/tasks`),
    addMessageTask: (messageId: string, input: { title?: string; dueAt?: string | null; summary?: string | null }) => this.call(CommitmentView, 'POST', `/api/workspace/messages/${messageId}/tasks`, input),
    findTasks: (messageId: string) => this.call(FollowupsResult, 'POST', `/api/workspace/messages/${messageId}/find-tasks`),
    reply: (messageId: string, body: string) => this.call(zod.object({ ok: zod.literal(true), to: zod.string() }), 'POST', `/api/workspace/messages/${messageId}/reply`, { body }),
  }

  calendar = {
    sync: () => this.call(zod.object({ accounts: zod.array(zod.record(zod.string(), zod.unknown())) }), 'POST', '/api/calendar/sync'),
    events: (from: Date, to: Date) =>
      this.call(CalendarWindow, 'GET', `/api/calendar/events?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`),
  }

  /** The Sync button: every source at once */
  sync = {
    status: () => this.call(SyncStatus, 'GET', '/api/sync'),
    now: () => this.call(SyncAllResult, 'POST', '/api/sync'),
  }

  /** Sender tiers, tags and message importance (backend: /api/triage) */
  triage = {
    senders: () => this.call(SenderView.array(), 'GET', '/api/triage/senders'),
    setSenderTier: (personId: string, tier: Tier) => this.call(OkSchema, 'PATCH', `/api/triage/senders/${personId}`, { tier }),
    tags: () => this.call(TagView.array(), 'GET', '/api/triage/tags'),
    createTag: (name: string, color?: string | null, description?: string | null) => this.call(TagView, 'POST', '/api/triage/tags', { name, color: color ?? null, description: description ?? null }),
    updateTag: (id: string, patch: { name?: string; color?: string | null; description?: string | null }) => this.call(OkSchema, 'PATCH', `/api/triage/tags/${id}`, patch),
    deleteTag: (id: string) => this.call(OkSchema, 'DELETE', `/api/triage/tags/${id}`),
    setMessageTags: (messageId: string, tagIds: string[]) => this.call(OkSchema, 'PUT', `/api/triage/messages/${messageId}/tags`, { tagIds }),
    setMessageImportance: (messageId: string, importance: Tier) => this.call(OkSchema, 'PATCH', `/api/triage/messages/${messageId}`, { importance }),
    /** Classify everything not yet classified (rules, history, then the model) */
    run: () => this.call(TriageRunResult, 'POST', '/api/triage/run'),
    /** Re-tag the 200 most recent messages (keeps tags you set by hand) */
    retag: () => this.call(TriageRunResult, 'POST', '/api/triage/retag'),
  }

  admin = {
    users: () => this.call(AdminUserView.array(), 'GET', '/api/admin/users'),
    updateUser: (id: string, patch: { role?: 'user' | 'superuser'; disabled?: boolean; aiDailyLimitUsd?: number | null }) => this.call(OkSchema, 'PATCH', `/api/admin/users/${id}`, patch),
    activity: () => this.call(AuditEventView.array(), 'GET', '/api/admin/activity'),
    connectors: () => this.call(ConnectorHealth.array(), 'GET', '/api/admin/connectors'),
    invites: () => this.call(InviteView.array(), 'GET', '/api/admin/invites'),
    /** Invite a tester by email or mobile number (with country code); only a keyed hash is stored */
    invite: (identifier: string, label: string) => this.call(InviteView, 'POST', '/api/admin/invites', { identifier, label }),
    revokeInvite: (id: string) => this.call(OkSchema, 'DELETE', `/api/admin/invites/${id}`),
    /** The cost meter: AI spend per day, per user, per agent and model */
    usage: (days = 30) => this.call(AdminUsageView, 'GET', `/api/admin/usage?days=${days}`),
  }
}

export class ApiError extends Error {
  /** The machine code from a 401/403 body ({ error: "not_invited" }), when there is one */
  readonly code: AccessCode | null
  /** The server's human message, or the raw body */
  readonly detail: string
  constructor(public readonly status: number, body: string) {
    super(`API ${status}: ${body}`)
    let code: AccessCode | null = null, detail = body
    try {
      const j = JSON.parse(body) as { error?: unknown; message?: unknown }
      const parsed = AccessCode.safeParse(j.error)
      if (parsed.success) code = parsed.data
      detail = typeof j.message === 'string' ? j.message : typeof j.error === 'string' ? j.error : body
    } catch { /* not JSON */ }
    this.code = code
    this.detail = detail
  }
}

import { z as zod } from 'zod'
const OkSchema = zod.object({ ok: zod.literal(true) })
const VoidSchema = zod.undefined()

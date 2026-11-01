import { z } from 'zod'

/** Triage tier for a sender or a message: care, sometimes care, don't care. */
export const Tier = z.enum(['important', 'sometimes', 'ignore'])
export type Tier = z.infer<typeof Tier>

// ---- Materials: attachments and links found in messages ----
//
// Graph storage (shared contract):
//   document nodes: kind 'document', title = file name or link label,
//     props { docKind: 'file' | 'link', provider, mimeType, size, url, key (dedupe), actionable,
//             attachment?: { serverId, gmailMessageId, attachmentId }, opened?: boolean }
//   edges: document -attached_to-> message
//   event props: joinUrl / joinProvider / joinFrom (when the invite has no link but a message does)
//   prep task props: { kind: 'materials', checklist: [{ documentId, done }] }

export const DocProvider = z.enum([
  'gmail-attachment', 'google-doc', 'google-sheet', 'google-slides', 'google-drive',
  'dropbox', 'onedrive', 'sharepoint', 'box', 'docusign', 'zoom', 'meet', 'teams', 'webex', 'web',
])
export type DocProvider = z.infer<typeof DocProvider>

export const DocumentView = z.object({
  id: z.uuid(),
  kind: z.enum(['file', 'link']),
  provider: DocProvider,
  name: z.string(),
  mimeType: z.string().nullable(),
  size: z.number().int().nullable(),
  /** Where Open goes: a link's URL (opened as the right Google account), or null for files (download through the API) */
  url: z.string().nullable(),
  /** Links that do something when opened (sign, unsubscribe, sign in): never opened automatically */
  actionable: z.boolean(),
  opened: z.boolean(),
  from: z.object({ messageId: z.uuid(), title: z.string(), sender: z.string().nullable(), at: z.string() }),
})
export type DocumentView = z.infer<typeof DocumentView>

export const ChecklistItem = z.object({ documentId: z.uuid(), label: z.string(), done: z.boolean() })
export type ChecklistItem = z.infer<typeof ChecklistItem>

/** Node kinds the app understands natively. The column is free text so agents can add more. */
export const NodeKind = z.enum([
  'commitment',
  'event',
  'person',
  'organization',
  'project',
  'message',
  'document',
  'place',
  'topic',
])
export type NodeKind = z.infer<typeof NodeKind>

export const CommitmentStatus = z.enum(['proposed', 'open', 'in_progress', 'waiting', 'done', 'dropped'])
export type CommitmentStatus = z.infer<typeof CommitmentStatus>

export const ToolPolicy = z.enum(['autonomous', 'ask', 'disabled'])
export type ToolPolicy = z.infer<typeof ToolPolicy>

export const McpTransport = z.enum(['streamable_http', 'sse', 'stdio'])
export type McpTransport = z.infer<typeof McpTransport>

export const ConnectionStatus = z.enum(['pending_auth', 'connected', 'error', 'disabled'])
export type ConnectionStatus = z.infer<typeof ConnectionStatus>

// ---- API contracts (shared by api, web, mobile, desktop) ----

export const CommitmentView = z.object({
  id: z.uuid(),
  title: z.string(),
  summary: z.string().nullable(),
  status: CommitmentStatus,
  dueAt: z.iso.datetime().nullable(),
  startsAt: z.iso.datetime().nullable(),
  endsAt: z.iso.datetime().nullable(),
  isAllDay: z.boolean(),
  priority: z.number().int(),
  updatedAt: z.iso.datetime(),
  completedAt: z.iso.datetime().nullable().optional(),
  /** Where it came from, for the badge on the task list; null for tasks the user typed in */
  source: z.object({ slug: z.string(), label: z.string() }).nullable().optional(),
  project: z.string().nullable().optional(),
  projectId: z.uuid().nullable().optional(),
  /** meeting: the calendar event itself; prep / followup: linked to a meeting; task: anything else */
  kind: z.enum(['task', 'meeting', 'prep', 'followup']).optional(),
  /** The event node this task is, or prepares for, or follows up */
  meetingId: z.uuid().nullable().optional(),
  meetingTitle: z.string().nullable().optional(),
  /** The message (email thread or chat message) the task came from or follows up */
  regarding: z.object({ messageId: z.uuid(), title: z.string() }).nullable().optional(),
  /** A "read the materials" prep task: one item per document */
  checklist: z.array(z.object({ documentId: z.uuid(), label: z.string(), done: z.boolean() })).nullable().optional(),
})
export type CommitmentView = z.infer<typeof CommitmentView>

export const CreateCommitment = z.object({
  title: z.string().min(1).max(500),
  summary: z.string().max(5000).optional(),
  dueAt: z.iso.datetime().optional(),
  priority: z.number().int().min(-2).max(2).default(0),
})
export type CreateCommitment = z.infer<typeof CreateCommitment>

export const UpdateCommitment = z.object({
  title: z.string().min(1).max(500).optional(),
  summary: z.string().max(5000).nullable().optional(),
  status: CommitmentStatus.optional(),
  dueAt: z.iso.datetime().nullable().optional(),
  priority: z.number().int().min(-2).max(2).optional(),
  /** Put the task in one of your projects, or null to take it out */
  projectId: z.uuid().nullable().optional(),
})
export type UpdateCommitment = z.infer<typeof UpdateCommitment>

export const McpServerView = z.object({
  id: z.uuid(),
  label: z.string(),
  catalogSlug: z.string().nullable(),
  transport: McpTransport,
  endpoint: z.string(),
  status: ConnectionStatus,
  lastError: z.string().nullable(),
  advertisedTools: z.array(z.object({ name: z.string(), description: z.string().optional() })),
  lastSyncedAt: z.iso.datetime().nullable(),
})
export type McpServerView = z.infer<typeof McpServerView>

export const AddMcpServer = z.object({
  label: z.string().min(1).max(100),
  catalogSlug: z.string().optional(),
  transport: McpTransport,
  endpoint: z.string().min(1),
})
export type AddMcpServer = z.infer<typeof AddMcpServer>

export const SetToolPolicy = z.object({
  toolName: z.string().min(1),
  policy: ToolPolicy,
})
export type SetToolPolicy = z.infer<typeof SetToolPolicy>

export const SyncResult = z.object({
  fetched: z.number().int(),
  proposed: z.number().int(),
  duplicates: z.number().int(),
  skipped: z.number().int(),
  errors: z.array(z.string()),
  /** How the items were read: the connector's MCP server, or a temporary REST fallback */
  via: z.enum(['mcp', 'gmail-api', 'chat-api']).optional(),
  /** Calendar sync: prep tasks the meeting-prep agent proposed */
  prepProposed: z.number().int().optional(),
  /** Messages the triage classifier settled during this sync */
  triaged: z.number().int().optional(),
  /** Messages linked to meetings automatically on this sync */
  contextLinked: z.number().int().optional(),
  /** Items skipped before extraction because triage says they do not matter */
  ignored: z.number().int().optional(),
  /** Items left for a later sync because the user's daily AI allowance is used up */
  deferred: z.number().int().optional(),
})
export type SyncResult = z.infer<typeof SyncResult>

/** One pass over all of your connected sources (the Sync button, and the timed sync) */
export const SyncAllResult = z.object({
  /** Connections synced (mail, chat and calendar accounts) */
  connections: z.number().int(),
  failed: z.number().int(),
  /** New messages and events read */
  fetched: z.number().int(),
  /** Tasks proposed from them */
  proposed: z.number().int(),
  /** Accounts Google no longer accepts: they need "Sign in again" in Settings › Setup */
  needsSignIn: z.array(z.string()),
  errors: z.array(z.object({ account: z.string(), error: z.string() })),
})
export type SyncAllResult = z.infer<typeof SyncAllResult>

/** When your sources last synced, for the Sync button */
export const SyncStatus = z.object({
  /** The oldest of your connections' last syncs: everything is at least this current */
  lastSyncedAt: z.iso.datetime().nullable(),
  connections: z.number().int(),
  needsSignIn: z.array(z.string()),
})
export type SyncStatus = z.infer<typeof SyncStatus>

export const AuthorizeResult = z.object({
  authorizationUrl: z.string().optional(),
  authorized: z.literal(true).optional(),
})
export type AuthorizeResult = z.infer<typeof AuthorizeResult>

export const SetCredential = z.object({
  kind: z.enum(['api_key']),
  value: z.string().min(1).max(10_000),
})
export type SetCredential = z.infer<typeof SetCredential>

/** An entry in the built-in connector catalog shown on the setup page. */
export const CatalogEntry = z.object({
  slug: z.string(),
  name: z.string(),
  description: z.string(),
  transport: McpTransport,
  /** Default endpoint for hosted servers; empty when the user must supply one. */
  endpoint: z.string(),
  /**
   * How the user authenticates: MCP OAuth 2.1 flow, Google sign-in run by Weftotum (Google does not
   * support dynamic client registration), pasted API key, or nothing.
   */
  auth: z.enum(['oauth', 'google', 'api_key', 'none']),
  /** One connection per account is normal for this connector (e.g. several Gmail accounts). */
  multiAccount: z.boolean().default(false),
  /** False when there is no way to connect yet; `note` says why. */
  available: z.boolean().default(true),
  note: z.string().optional(),
  /** Ingestion cadence hint for the Temporal schedule, in minutes. 0 = actions only. */
  pollMinutes: z.number().int().nonnegative(),
})
export type CatalogEntry = z.infer<typeof CatalogEntry>

// ---- Admin console contracts ----

export const UserRole = z.enum(['user', 'superuser'])
export type UserRole = z.infer<typeof UserRole>

export const AdminUserView = z.object({
  id: z.uuid(),
  /** What they sign in with, kind and masked (p•••@example.com, +1•••••4567); null if unknown */
  kind: z.enum(['email', 'phone']).nullable(),
  contactMasked: z.string().nullable(),
  displayName: z.string().nullable(),
  role: UserRole,
  disabledAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  connectedServers: z.number().int(),
})
export type AdminUserView = z.infer<typeof AdminUserView>

export const AuditEventView = z.object({
  id: z.uuid(),
  userId: z.uuid().nullable(),
  actor: z.string(),
  event: z.string(),
  target: z.string().nullable(),
  detail: z.record(z.string(), z.unknown()),
  at: z.iso.datetime(),
})
export type AuditEventView = z.infer<typeof AuditEventView>

/** Fleet view of MCP servers across all users, aggregated per catalog slug. */
export const ConnectorHealth = z.object({
  catalogSlug: z.string(),
  total: z.number().int(),
  connected: z.number().int(),
  errored: z.number().int(),
  lastSyncedAt: z.iso.datetime().nullable(),
})
export type ConnectorHealth = z.infer<typeof ConnectorHealth>

/**
 * Relations the app understands natively. `edges.relation` is free text so agents can coin new
 * ones, but anything the UI renders or the scheduler reasons about should be one of these.
 * Read each as "from --relation--> to".
 */
export const Relation = z.enum([
  // commitments and events
  'owed_to',        // commitment -> person        I promised this to them
  'requested_by',   // commitment -> person        they asked me for it
  'assigned_to',    // commitment -> person        delegated (I am waiting on them)
  'part_of',        // commitment|event -> project
  'blocks',         // commitment -> commitment
  'scheduled_as',   // commitment -> event         the time I blocked to do it
  'prepares_for',   // commitment -> event         prep work for a meeting
  'follows_up',     // commitment -> event|message produced by that meeting or thread
  // people and places
  'attends',        // person -> event
  'works_at',       // person -> organization
  'located_at',     // event|organization -> place
  // evidence
  'mentioned_in',   // any -> message|document     where the agent saw it
  'about',          // message|document -> topic|project|person
  'attached_to',    // document -> message|event
  'derived_from',   // any -> any                  the agent inferred this node from that one
  'sent_by',        // message -> person           who wrote it
])
export type Relation = z.infer<typeof Relation>

// ---- Three-column workspace ----

export const SourceGrouping = z.enum(['system', 'sender', 'project', 'tag'])
export type SourceGrouping = z.infer<typeof SourceGrouping>

/** One ingested item (an email thread, a chat message) as the left column shows it. */
export const MessageView = z.object({
  id: z.uuid(),
  title: z.string(),
  from: z.string().nullable(),
  snippet: z.string(),
  observedAt: z.string(),
  url: z.string().nullable(),
  system: z.object({ slug: z.string(), label: z.string() }),
  taskIds: z.array(z.uuid()),
  /** event: a calendar event (selecting it opens its meeting task); message otherwise */
  kind: z.enum(['message', 'event']).optional(),
  importance: Tier.nullable().optional(),
  tags: z.array(z.object({ id: z.uuid(), name: z.string(), color: z.string().nullable() })).optional(),
  senderTier: Tier.nullable().optional(),
  /** When listed as a meeting's context: how it got linked, why, and when it arrived relative to the meeting */
  link: z.object({ by: z.enum(['user', 'auto']), reason: z.string().nullable(), when: z.enum(['before', 'during', 'after']) }).optional(),
})
export type MessageView = z.infer<typeof MessageView>

export const SourceGroup = z.object({
  key: z.string(),
  label: z.string(),
  sublabel: z.string().nullable(),
  /** Connector slug when grouped by system, for the type icon */
  slug: z.string().nullable().optional(),
  /** The connected account this group belongs to, when grouped by system */
  account: z.string().nullable().optional(),
  /** Parent group key: Google Chat channels sit under their account's "Google Chat" group */
  parent: z.string().nullable().optional(),
  /** Sender tier, when grouped by people */
  tier: Tier.nullable().optional(),
  messages: z.array(MessageView),
  /** Every task linked to any message in the group; selecting the group filters the task list to these */
  taskIds: z.array(z.uuid()),
})
export type SourceGroup = z.infer<typeof SourceGroup>

/** The right column's grouped view: open tasks organised by where they are headed. */
export const TargetGroup = z.object({
  key: z.string(),
  label: z.string(),
  sublabel: z.string().nullable(),
  taskIds: z.array(z.uuid()),
})
export type TargetGroup = z.infer<typeof TargetGroup>

export const PersonRef = z.object({ id: z.uuid(), name: z.string(), email: z.string().nullable() })

export const MeetingView = z.object({
  eventId: z.uuid(),
  taskId: z.uuid().nullable(),
  title: z.string(),
  start: z.string(),
  end: z.string(),
  location: z.string().nullable(),
  url: z.string().nullable(),
  meetUrl: z.string().nullable(),
  attendees: z.number().int(),
  response: z.string().nullable(),
  calendar: z.string(),
  cancelled: z.boolean(),
  /** Where the join link came from when the invite had none, e.g. "Cyndy Sherwood's email" */
  joinFrom: z.string().nullable().optional(),
  joinProvider: z.enum(['zoom', 'meet', 'teams', 'webex']).nullable().optional(),
})
export type MeetingView = z.infer<typeof MeetingView>

export const AddLinkedTask = z.object({ kind: z.enum(['prep', 'followup']), title: z.string().trim().min(1).max(500).optional() })
export type AddLinkedTask = z.infer<typeof AddLinkedTask>

export const TaskContext = z.object({
  task: CommitmentView,
  direction: z.enum(['i_owe', 'owed_to_me']).nullable(),
  evidence: z.string().nullable(),
  owedTo: PersonRef.nullable(),
  waitingOn: PersonRef.nullable(),
  project: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  messages: z.array(MessageView),
  /** The meeting this task is, prepares for, or follows up, with everything linked to it */
  meeting: MeetingView.nullable(),
  prep: z.array(CommitmentView),
  followups: z.array(CommitmentView),
  /** Emails and chats linked to the meeting ('about' edges) */
  relatedMessages: z.array(MessageView).optional(),
  /** Attachments and links: for a meeting, from all its related messages; otherwise from the task's messages */
  materials: z.array(DocumentView).optional(),
})
export type TaskContext = z.infer<typeof TaskContext>

/** A message in a live conversation pulled from the source system for the workspace. */
export const ConversationEntry = z.object({
  id: z.string(),
  from: z.string(),
  at: z.string(),
  body: z.string(),
  mine: z.boolean(),
  /** A bounce or other delivery notice, shown as a notice rather than a person's message */
  system: z.boolean().optional(),
  /** My reply that bounced */
  undelivered: z.boolean().optional(),
})
export type ConversationEntry = z.infer<typeof ConversationEntry>

export const Conversation = z.object({
  system: z.object({ slug: z.string(), label: z.string() }),
  title: z.string(),
  url: z.string().nullable(),
  entries: z.array(ConversationEntry),
  /** Who a reply goes to, in words, or null when replying is not possible here */
  replyTo: z.string().nullable(),
  /** Shown above the reply box: the sender does not take replies, or the last reply bounced */
  warning: z.string().nullable().optional(),
  /** Attachments and links in this conversation */
  documents: z.array(DocumentView).optional(),
})
export type Conversation = z.infer<typeof Conversation>

export const SendReply = z.object({ body: z.string().trim().min(1).max(50_000) })
export type SendReply = z.infer<typeof SendReply>

export const DraftReply = z.object({ text: z.string() })
export type DraftReply = z.infer<typeof DraftReply>

// ---- Calendar strip ----

export const CalendarEvent = z.object({
  id: z.string(),
  title: z.string(),
  start: z.string(),
  end: z.string(),
  allDay: z.boolean(),
  location: z.string().nullable(),
  url: z.string().nullable(),
  meetUrl: z.string().nullable(),
  attendees: z.number().int(),
  /** The user's own response, when invited */
  response: z.enum(['accepted', 'tentative', 'declined', 'needsAction']).nullable(),
  calendar: z.object({ id: z.string(), name: z.string(), account: z.string(), color: z.string().nullable(), owned: z.boolean().optional() }),
  /** The meeting task on the task list, when there is one: clicking the event opens it there */
  taskId: z.uuid().nullable().optional(),
})
export type CalendarEvent = z.infer<typeof CalendarEvent>

export const CalendarWindow = z.object({
  events: z.array(CalendarEvent),
  /** Connections that could not be read, so the strip can say so instead of looking empty */
  errors: z.array(z.object({ account: z.string(), error: z.string() })),
  connected: z.number().int(),
})
export type CalendarWindow = z.infer<typeof CalendarWindow>

// ---- Meeting agents ----

/** Paste a transcript, notes, or plain instructions; the follow-up agent proposes linked follow-ups. */
export const FollowupsFromNotes = z.object({ notes: z.string().trim().min(1).max(200_000) })
export type FollowupsFromNotes = z.infer<typeof FollowupsFromNotes>

export const FollowupsResult = z.object({ created: z.array(CommitmentView) })
export type FollowupsResult = z.infer<typeof FollowupsResult>

// ---- Triage: which senders and messages matter ----
//
// Graph storage (shared contract):
//   person node props:  tier, tierSource, tierReason
//   message node props: importance, importanceReason, classifiedBy, tagged (true once classified)
//   tag nodes:          kind 'tag', title = name, props { color?: string | null, builtin?: boolean }
//   edges:              message -tagged-> tag
// A user-set value (source 'user') is never overwritten by rules, history or the model.

export const TierSource = z.enum(['rule', 'history', 'model', 'user'])
export type TierSource = z.infer<typeof TierSource>

export const SenderView = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.string().nullable(),
  tier: Tier.nullable(),
  tierSource: TierSource.nullable(),
  tierReason: z.string().nullable(),
  messages: z.number().int(),
  lastSeen: z.string().nullable(),
  /** Never reviewed by the user (tier not set by 'user') */
  unreviewed: z.boolean(),
})
export type SenderView = z.infer<typeof SenderView>

export const TagView = z.object({
  id: z.uuid(),
  name: z.string(),
  color: z.string().nullable(),
  /** What belongs in this tag; the classifier reads it */
  description: z.string().nullable().optional(),
  builtin: z.boolean(),
  messages: z.number().int(),
})
export type TagView = z.infer<typeof TagView>

export const SetTier = z.object({ tier: Tier })
export const CreateTag = z.object({ name: z.string().trim().min(1).max(40), color: z.string().max(20).nullable().optional(), description: z.string().trim().max(300).nullable().optional() })
export const UpdateTag = z.object({ name: z.string().trim().min(1).max(40).optional(), color: z.string().max(20).nullable().optional(), description: z.string().trim().max(300).nullable().optional() })
export const SetMessageTags = z.object({ tagIds: z.array(z.uuid()).max(20) })
export const SetImportance = z.object({ importance: Tier })

export const TriageRunResult = z.object({
  classified: z.number().int(),
  byRule: z.number().int(),
  byHistory: z.number().int(),
  byModel: z.number().int(),
  sendersTiered: z.number().int(),
  tagsCreated: z.number().int(),
  errors: z.array(z.string()),
})
export type TriageRunResult = z.infer<typeof TriageRunResult>

// ---- Follow-ups on messages ----
export const AddMessageTask = z.object({
  title: z.string().trim().min(1).max(500).optional(),
  dueAt: z.iso.datetime().nullable().optional(),
  summary: z.string().max(5000).nullable().optional(),
  priority: z.number().int().min(-2).max(2).optional(),
})
export type AddMessageTask = z.infer<typeof AddMessageTask>

// ---- Linking messages and meetings ----
export const MeetingRef = z.object({ eventId: z.uuid(), taskId: z.uuid().nullable(), title: z.string(), start: z.string(), by: z.enum(['user', 'auto']).optional(), reason: z.string().nullable().optional() })
export type MeetingRef = z.infer<typeof MeetingRef>
export const MessageMeetings = z.object({
  linked: z.array(MeetingRef),
  suggested: z.array(MeetingRef.extend({ reason: z.string() })),
  upcoming: z.array(MeetingRef),
})
export type MessageMeetings = z.infer<typeof MessageMeetings>
export const MeetingMessages = z.object({ linked: z.array(MessageView), suggested: z.array(MessageView), recent: z.array(MessageView) })
export type MeetingMessages = z.infer<typeof MeetingMessages>

// ---- Searching Gmail beyond what has synced ----
export const MailSearchHit = z.object({
  serverId: z.uuid(),
  account: z.string(),
  threadId: z.string(),
  subject: z.string(),
  from: z.string(),
  date: z.string(),
  snippet: z.string(),
  messages: z.number().int(),
  /** Set when Weftotum already stores this thread */
  messageId: z.uuid().nullable(),
})
export type MailSearchHit = z.infer<typeof MailSearchHit>
export const MailSearchResult = z.object({ hits: z.array(MailSearchHit), errors: z.array(z.object({ account: z.string(), error: z.string() })) })
export const ImportThread = z.object({ serverId: z.uuid(), threadId: z.string().min(1).max(200) })

// ---- User preferences ----

/**
 * Personal settings, stored on the user record so they follow you across devices. Add new ones here
 * with a default; a stored value that no longer validates falls back to its default.
 */
export const UserPreferences = z.object({
  /** Ask "Delete this task?" before deleting. Off: the trash button deletes straight away. */
  confirmDelete: z.boolean(),
  /** Agents may start new projects when nothing you defined fits. Off: they only file into existing ones. */
  agentProjects: z.boolean(),
  /** The chat assistant may save things to remember across chats (Settings › Chat lists them). */
  chatMemory: z.boolean(),
  /** How strong accent colours are (group colours on the Focus ring and its lanes), independent of theme */
  colorStrength: z.enum(['subtle', 'vivid']),
  /** Sync mail, chat and calendars every ten minutes in the background. Off: only the Sync button syncs. */
  autoSync: z.boolean(),
})
export type UserPreferences = z.infer<typeof UserPreferences>
export const DEFAULT_PREFERENCES: UserPreferences = { confirmDelete: true, agentProjects: true, chatMemory: true, colorStrength: 'subtle', autoSync: true }
/** A change to one or more preferences; unknown keys are rejected */
export const UpdatePreferences = UserPreferences.partial().strict()
export type UpdatePreferences = z.infer<typeof UpdatePreferences>

/**
 * Defaults this deployment applies to anyone who hasn't chosen. Set once at startup by the server
 * and the scheduled jobs; the hosted app turns the background sync off by default
 * (AUTO_SYNC_DEFAULT=off), while running locally it stays on.
 */
let deploymentDefaults: UserPreferences = DEFAULT_PREFERENCES
export function setPreferenceDefaults(patch: Partial<UserPreferences>) { deploymentDefaults = { ...DEFAULT_PREFERENCES, ...patch } }
/** AUTO_SYNC_DEFAULT=off|on (default on) */
export function preferenceDefaultsFromEnv(env: Record<string, string | undefined>): Partial<UserPreferences> {
  return env.AUTO_SYNC_DEFAULT?.trim().toLowerCase() === 'off' ? { autoSync: false } : {}
}

/** Stored preferences with defaults for anything missing or no longer valid */
export function resolvePreferences(stored: unknown): UserPreferences {
  const out: Record<string, unknown> = { ...deploymentDefaults }
  if (stored && typeof stored === 'object') {
    for (const [k, schema] of Object.entries(UserPreferences.shape)) {
      const r = (schema as z.ZodType).safeParse((stored as Record<string, unknown>)[k])
      if (r.success) out[k] = r.data
    }
  }
  return out as UserPreferences
}

// ---- Projects ----

/**
 * A project, deal, client or team that tasks belong to (task -part_of-> project). Projects you define
 * have a description the agents follow when filing tasks; agents may also start projects of their own,
 * which you can keep, merge into one of yours, or delete.
 */
export const ProjectView = z.object({
  id: z.uuid(),
  name: z.string(),
  /** What belongs in this project; the agents read it */
  description: z.string().nullable(),
  color: z.string().nullable(),
  /** user: you defined it (or kept an agent's); agent: started by an agent, awaiting your review */
  definedBy: z.enum(['user', 'agent']),
  openTasks: z.number().int(),
  doneTasks: z.number().int(),
  updatedAt: z.string(),
})
export type ProjectView = z.infer<typeof ProjectView>
export const CreateProject = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).nullable().optional(),
  color: z.string().max(20).nullable().optional(),
})
export type CreateProject = z.infer<typeof CreateProject>
export const UpdateProject = CreateProject.partial().extend({
  /** Adopt an agent's project as one of yours */
  keep: z.literal(true).optional(),
})
export type UpdateProject = z.infer<typeof UpdateProject>
export const MergeProject = z.object({ into: z.uuid() })

// ---- Accounts ----

export const IdentifierKind = z.enum(['email', 'phone'])
export type IdentifierKind = z.infer<typeof IdentifierKind>

/** Who you are, as the API sees you. The contact is your own identifier, decrypted for you only. */
export const MeView = z.object({
  id: z.uuid(),
  kind: IdentifierKind.nullable(),
  contact: z.string().nullable(),
  displayName: z.string().nullable(),
  role: z.enum(['user', 'superuser']),
  mode: z.enum(['local', 'cloud']),
  /** How you signed in: password, phone, google.com, local */
  provider: z.string(),
  timezone: z.string().optional(),
})
export type MeView = z.infer<typeof MeView>
export const UpdateMe = z.object({
  timezone: z.string().min(1).max(64).optional(),
  displayName: z.string().trim().min(1).max(80).nullable().optional(),
}).refine((b) => b.timezone !== undefined || b.displayName !== undefined, 'nothing to change')

/** Machine codes the API sends with 401/403 so the sign-in screen can explain what happened */
export const AccessCode = z.enum(['unauthenticated', 'not_invited', 'verify_email', 'registration_closed', 'account_disabled'])
export type AccessCode = z.infer<typeof AccessCode>

/** An invitation: only a label and the kind; the invited identifier is kept as a keyed hash */
export const InviteView = z.object({
  id: z.string(),
  kind: IdentifierKind,
  label: z.string(),
  createdAt: z.string(),
  usedAt: z.string().nullable(),
})
export type InviteView = z.infer<typeof InviteView>
export const CreateInvite = z.object({ identifier: z.string().trim().min(3).max(254), label: z.string().trim().min(1).max(60) })
export type CreateInvite = z.infer<typeof CreateInvite>

// ---- Chat ----

/** Longest message you can send to the assistant */
export const CHAT_MAX_CHARS = 4000

export const ChatThreadView = z.object({ id: z.uuid(), title: z.string(), updatedAt: z.string() })
export type ChatThreadView = z.infer<typeof ChatThreadView>
export const ChatMessageView = z.object({
  id: z.uuid(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  blocked: z.boolean(),
  createdAt: z.string(),
})
export type ChatMessageView = z.infer<typeof ChatMessageView>
export const ChatMemoryView = z.object({ id: z.uuid(), content: z.string(), createdAt: z.string() })
export type ChatMemoryView = z.infer<typeof ChatMemoryView>
export const SendChatMessage = z.object({ content: z.string().trim().min(1).max(CHAT_MAX_CHARS) })
export const CreateChatThread = z.object({ title: z.string().trim().min(1).max(80).optional() })

/**
 * What the chat stream sends, one Server-Sent Event per item:
 *  start   the user's message was saved (and whether moderation stopped it)
 *  text    a piece of the reply
 *  status  what the assistant is doing ("Looking at your tasks…")
 *  memory  it saved something to remember (shown with Undo)
 *  task    it proposed a task for you to accept
 *  replace the reply as shown so far is replaced (moderation, refusal or masking)
 *  done    the reply is complete and saved
 *  error   something went wrong; the reply may be partial
 */
export type ChatEvent =
  | { type: 'start'; userMessageId: string; blocked: boolean }
  | { type: 'text'; text: string }
  | { type: 'status'; text: string }
  | { type: 'memory'; memory: { id: string; content: string } }
  | { type: 'task'; task: { id: string; title: string } }
  | { type: 'replace'; text: string; reason: 'moderation' | 'refusal' | 'mask' }
  | { type: 'done'; messageId: string; title: string }
  | { type: 'error'; error: string }

// ---- AI usage and limits ----

/** Your own AI spend today (UTC) and your daily allowance; limitUsd null means no limit */
export const MeUsage = z.object({
  todayUsd: z.number(),
  limitUsd: z.number().nullable(),
  /** When today's allowance resets: the next midnight UTC */
  resetsAt: z.string(),
})
export type MeUsage = z.infer<typeof MeUsage>

// ---- AI providers: the app's AI or the user's own key (Settings › AI) ----

export const LlmProviderId = z.enum(['anthropic', 'openai', 'gemini', 'xai'])
export type LlmProviderId = z.infer<typeof LlmProviderId>
const ModelId = z.string().trim().min(1).max(100).regex(/^[\w.:/-]+$/, 'not a model id')
/** The models used with a key, by tier: fast (triage, moderation), standard (extraction, prep), best (drafts, chat) */
export const LlmTierModels = z.object({ fast: ModelId.optional(), standard: ModelId.optional(), best: ModelId.optional() })
export type LlmTierModels = z.infer<typeof LlmTierModels>

export const AiSettingsView = z.object({
  /** The provider of the user's own key in use; null = the app's AI */
  active: LlmProviderId.nullable(),
  /** Whether the server can keep keys (it needs CREDENTIAL_MASTER_KEY) */
  canStoreKeys: z.boolean(),
  /** The app's AI: whether it is set up, and the user's allowance on it today */
  app: z.object({ available: z.boolean(), todayUsd: z.number(), limitUsd: z.number().nullable() }),
  /** Spend on the user's own keys: today and the last 30 days, and the cap they set (null = none) */
  own: z.object({ todayUsd: z.number(), d30Usd: z.number(), limitUsd: z.number().nullable() }),
  providers: z.array(z.object({
    id: LlmProviderId,
    label: z.string(),
    keysUrl: z.string(),
    defaults: z.object({ fast: z.string(), standard: z.string(), best: z.string() }),
    /** The saved key (last four characters only), or null */
    key: z.object({ last4: z.string(), models: LlmTierModels, checkedAt: z.string().nullable(), lastError: z.string().nullable() }).nullable(),
  })),
  resetsAt: z.string(),
})
export type AiSettingsView = z.infer<typeof AiSettingsView>

export const SaveLlmKey = z.object({ key: z.string().trim().min(8).max(500), models: LlmTierModels.optional() })
export const UpdateAiSettings = z.object({
  active: LlmProviderId.nullable().optional(),
  dailyLimitUsd: z.number().min(0).max(10_000).nullable().optional(),
}).refine((b) => b.active !== undefined || b.dailyLimitUsd !== undefined, 'nothing to change')
/** A key check: the text models the key can use, or why it failed */
export const LlmKeyCheck = z.union([
  z.object({ ok: z.literal(true), models: z.array(z.string()) }),
  z.object({ ok: z.literal(false), error: z.string() }),
])
export type LlmKeyCheck = z.infer<typeof LlmKeyCheck>

const UsageSlice = z.object({ name: z.string(), usd: z.number(), calls: z.number().int() })
export const AdminUsageUser = z.object({
  id: z.uuid(),
  /** Masked contact, or a label such as "local user"; never the full identifier */
  label: z.string(),
  role: z.enum(['user', 'superuser']),
  todayUsd: z.number(),
  d7Usd: z.number(),
  d30Usd: z.number(),
  /** Calls in the period asked for */
  calls: z.number().int(),
  /** The allowance that applies (override or role default); null = unlimited */
  limitUsd: z.number().nullable(),
  /** Set for this user specifically; null = the role default applies */
  limitOverrideUsd: z.number().nullable(),
  byAgent: z.array(UsageSlice),
  /** Spend by provider (anthropic, openai, gemini, xai) on the app's keys */
  byProvider: z.array(UsageSlice),
  /** Spend on the user's own keys in the last 30 days: theirs to pay, not in the totals above */
  ownKeyD30Usd: z.number(),
  byModel: z.array(UsageSlice),
})
export type AdminUsageUser = z.infer<typeof AdminUsageUser>
export const AdminUsageView = z.object({
  days: z.number().int(),
  totals: z.object({ todayUsd: z.number(), d7Usd: z.number(), d30Usd: z.number(), calls: z.number().int() }),
  /** One entry per UTC day in the period, oldest first, zero-filled */
  daily: z.array(z.object({ date: z.string(), usd: z.number(), calls: z.number().int() })),
  users: z.array(AdminUsageUser),
  /** Unattributed calls (made outside any user's context) in the period */
  unattributedUsd: z.number(),
  defaults: z.object({ userUsd: z.number().nullable(), superuserUsd: z.number().nullable(), totalUsd: z.number().nullable() }),
})
export type AdminUsageView = z.infer<typeof AdminUsageView>

// ---- Filter and Focus (prototype) ----

export const FocusLane = z.enum(['now', 'reply', 'do', 'read', 'glance', 'skip'])
export type FocusLane = z.infer<typeof FocusLane>
export const FocusGrouping = z.enum(['system', 'person', 'project', 'tag'])
export type FocusGrouping = z.infer<typeof FocusGrouping>

/** One input queue on the ring: an account's mail, a chat space, a calendar, a person, a project, a tag */
export const FocusQueue = z.object({
  id: z.string(),
  label: z.string(),
  /** mail, chat, calendar, person, project, tag, manual */
  kind: z.string(),
  /** The arc it sits in, which also picks its colour */
  groupKey: z.string(),
  volume7d: z.number().int(),
  /** Of that volume, how much made it into Now, Reply, Do or Read */
  signal7d: z.number().int(),
  lastAt: z.string().nullable(),
  /** When the app last synced this source (system queues only) */
  lastCheckedAt: z.string().nullable(),
})
export type FocusQueue = z.infer<typeof FocusQueue>
export const FocusRing = z.object({
  groups: z.array(z.object({ key: z.string(), label: z.string() })),
  queues: z.array(FocusQueue),
})
export type FocusRing = z.infer<typeof FocusRing>

export const FocusItem = z.object({
  id: z.string(),
  type: z.enum(['message', 'task', 'meeting']),
  title: z.string(),
  from: z.string().nullable(),
  at: z.string(),
  due: z.string().nullable(),
  lane: FocusLane,
  importance: z.number(),
  urgency: z.number(),
  reasons: z.array(z.string()),
  /** The queue this item belongs to under each grouping (null when it has none there) */
  queues: z.object({ system: z.string().nullable(), person: z.string().nullable(), project: z.string().nullable(), tag: z.string().nullable() }),
  refs: z.object({ messageId: z.string().optional(), taskId: z.string().optional(), meetingId: z.string().optional() }),
  /** Everything a Taskboard rule can match on: its sources (the connection and the queue), tags, projects, people */
  keys: z.object({ sources: z.array(z.string()), tags: z.array(z.string()), projects: z.array(z.string()), people: z.array(z.string()) }),
  /** The Taskboards this item is on (an item can be on several; none means Unsorted) */
  boards: z.array(z.string()),
})
export type FocusItem = z.infer<typeof FocusItem>

export const FocusView = z.object({
  generatedAt: z.string(),
  /** The system ring's queues: accounts, chat spaces and calendars */
  sources: z.array(FocusQueue),
  rings: z.object({ system: FocusRing, person: FocusRing, project: FocusRing, tag: FocusRing }),
  items: z.array(FocusItem),
  /** The lens: "all", "unsorted", or a Taskboard id */
  board: z.string(),
  /** Every board with how many items it holds now, so the switcher can show counts */
  boards: z.array(z.object({ id: z.string(), name: z.string(), colorToken: z.string(), count: z.number().int() })),
  counts: z.object({ all: z.number().int(), unsorted: z.number().int() }),
})
export type FocusView = z.infer<typeof FocusView>

// ---- The to-do list ----

/** What a task asks of you; the verb also says what "done" means */
export const TodoVerb = z.enum(['read', 'reply', 'do', 'prepare', 'attend', 'nudge'])
export type TodoVerb = z.infer<typeof TodoVerb>
/**
 * now · today · tomorrow · week (labelled "This Week" Sunday–Wednesday, "Next Week" Thursday–Saturday:
 * after tomorrow through the end of that week) · upcoming (dated, further out) · later (no date) · waiting
 */
export const TodoGroup = z.enum(['now', 'today', 'tomorrow', 'week', 'upcoming', 'later', 'waiting'])
export type TodoGroup = z.infer<typeof TodoGroup>
/** One row of the to-do list: zero or one per thread, task or meeting */
export const TodoItem = z.object({
  /** thread:MESSAGE_NODE_ID, task:COMMITMENT_ID or meeting:EVENT_ID */
  id: z.string(),
  verb: TodoVerb,
  /** A verb phrase: "Reply to Carter: service account" */
  title: z.string(),
  group: TodoGroup,
  /** Short reasons: "Carter is waiting 2 days", "Due in 3h" */
  why: z.array(z.string()),
  /** The system queue it came from (mail account, chat space, calendar, or "manual") */
  sourceId: z.string().nullable(),
  /** The account group, which picks the row's colour */
  groupKey: z.string().nullable(),
  at: z.string(),
  due: z.string().nullable(),
  importance: z.number(),
  urgency: z.number(),
  size: z.enum(['quick', 'short', 'long']).nullable(),
  refs: z.object({ messageId: z.string().optional(), taskId: z.string().optional(), meetingId: z.string().optional(), prepTaskIds: z.array(z.string()).optional() }),
  combined: z.enum(['read+reply', 'prep+attend']).optional(),
  /** Agent-suggested and not yet accepted */
  suggested: z.boolean().optional(),
  joinUrl: z.string().nullable().optional(),
})
export type TodoItem = z.infer<typeof TodoItem>
export const TodoView = z.object({
  generatedAt: z.string(),
  groups: z.array(z.object({ key: TodoGroup, items: z.array(TodoItem) })),
  /** The catch-up measure: is the inbox finished, and how fast it got that way today */
  finished: z.object({
    inboxFinished: z.boolean(),
    readLeft: z.number().int(),
    replyLeft: z.number().int(),
    clearedToday: z.number().int(),
    medianWaitTodayMinutes: z.number().nullable(),
  }),
  /** The lens: "all", "unsorted", or a Taskboard id */
  board: z.string(),
  boards: z.array(z.object({ id: z.string(), name: z.string(), colorToken: z.string(), count: z.number().int() })),
  counts: z.object({ all: z.number().int(), unsorted: z.number().int() }),
  /** On a board: every message and task in the lens, handled or not, so Sources can show the same lens */
  lens: z.object({ messageIds: z.array(z.string()), taskIds: z.array(z.string()) }).nullable(),
})
export type TodoView = z.infer<typeof TodoView>
export const HandleTodo = z.object({ as: z.enum(['read', 'no_reply', 'done']) })
export type HandleTodo = z.infer<typeof HandleTodo>

// ---- Taskboards ----

/** Ids a rule matches on. Sources are a whole connection ("conn:<id>") or one queue ("mail:<id>", "chat:<id>:<space>", "cal:<id>", "chatdm:<id>", "manual") */
export const TaskboardRuleSet = z.object({
  sourceIds: z.array(z.string().max(200)).max(200).default([]),
  tagIds: z.array(z.string().max(80)).max(200).default([]),
  projectIds: z.array(z.string().max(80)).max(200).default([]),
  personIds: z.array(z.string().max(80)).max(500).default([]),
})
export type TaskboardRuleSet = z.infer<typeof TaskboardRuleSet>
export const TaskboardRules = z.object({ include: TaskboardRuleSet.default({ sourceIds: [], tagIds: [], projectIds: [], personIds: [] }), exclude: TaskboardRuleSet.default({ sourceIds: [], tagIds: [], projectIds: [], personIds: [] }) })
export type TaskboardRules = z.infer<typeof TaskboardRules>
export const TaskboardSettings = z.object({
  importance: z.number().min(0).max(1).default(0),
  urgency: z.number().min(0).max(1).default(0),
  grouping: FocusGrouping.default('system'),
})
export type TaskboardSettings = z.infer<typeof TaskboardSettings>
export const COLOR_TOKENS = ['group-0', 'group-1', 'group-2', 'group-3', 'group-4', 'group-5', 'group-6', 'group-7', 'group-8', 'group-9'] as const
export const ColorToken = z.enum(COLOR_TOKENS)

export const TaskboardView = z.object({
  id: z.uuid(),
  name: z.string(),
  colorToken: z.string(),
  position: z.number().int(),
  rules: TaskboardRules,
  settings: TaskboardSettings,
})
export type TaskboardView = z.infer<typeof TaskboardView>
export const CreateTaskboard = z.object({
  name: z.string().trim().min(1).max(60),
  colorToken: ColorToken.optional(),
  rules: TaskboardRules.optional(),
  settings: TaskboardSettings.partial().optional(),
})
export type CreateTaskboard = z.infer<typeof CreateTaskboard>
export const UpdateTaskboard = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  colorToken: ColorToken.optional(),
  position: z.number().int().min(0).max(1000).optional(),
  rules: TaskboardRules.optional(),
  settings: TaskboardSettings.partial().optional(),
})
export type UpdateTaskboard = z.infer<typeof UpdateTaskboard>
/** What a board's editor can pick from */
export const TaskboardOptions = z.object({
  sources: z.array(z.object({ id: z.string(), label: z.string(), group: z.string() })),
  tags: z.array(z.object({ id: z.string(), label: z.string() })),
  projects: z.array(z.object({ id: z.string(), label: z.string() })),
  people: z.array(z.object({ id: z.string(), label: z.string(), detail: z.string().nullable() })),
})
export type TaskboardOptions = z.infer<typeof TaskboardOptions>


import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'

/**
 * pgvector column. Both server Postgres (with the pgvector extension) and PGlite
 * (which bundles pgvector) support it, so the same schema serves cloud and local mode.
 */
export const vector = (dimensions: number) =>
  customType<{ data: number[]; driverData: string }>({
    dataType: () => `vector(${dimensions})`,
    toDriver: (value) => `[${value.join(',')}]`,
    fromDriver: (value) => value.slice(1, -1).split(',').map(Number),
  })

export const EMBEDDING_DIMENSIONS = 1536

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}

// ---- Tenancy: one person is one tenant. Business licences attach to a person, not an org. ----

export const userRoleEnum = pgEnum('user_role', ['user', 'superuser'])

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Firebase Auth uid in cloud mode. The single local user has the fixed uid "local". */
  authUid: text('auth_uid').notNull(),
  /**
   * Only the single local user has an email here (local@weftotum.local). Cloud users are never stored
   * with their identifier in plain text: see identifierHash and contactEnc.
   */
  email: text('email'),
  /** What the user signs in with: an email address or a mobile number */
  identifierKind: text('identifier_kind').$type<'email' | 'phone'>(),
  /** Hex HMAC-SHA256(USER_ID_PEPPER, "kind:identifier"); the id is derived from the same digest */
  identifierHash: text('identifier_hash'),
  /** The identifier, AES-256-GCM sealed with CREDENTIAL_MASTER_KEY, so the user can be shown who they are */
  contactEnc: text('contact_enc'),
  role: userRoleEnum('role').notNull().default('user'),
  disabledAt: timestamp('disabled_at', { withTimezone: true }),
  displayName: text('display_name'),
  timezone: text('timezone').notNull().default('UTC'),
  /** UserPreferences: only the keys the user has changed; defaults fill the rest */
  preferences: jsonb('preferences').notNull().default({}),
  /** This user's daily AI allowance in micro-dollars; null = the default for their role, 0 = AI off */
  aiDailyLimitMicros: bigint('ai_daily_limit_micros', { mode: 'number' }),
  /** The provider of the user's own AI key the agents use; null = the app's AI (and its allowance) */
  llmProvider: text('llm_provider').$type<'anthropic' | 'openai' | 'gemini' | 'xai'>(),
  /** The user's own daily cap on spend through their own key, in micro-dollars; null = none */
  llmDailyLimitMicros: bigint('llm_daily_limit_micros', { mode: 'number' }),
  ...timestamps,
}, (t) => [
  uniqueIndex('users_email_idx').on(t.email),
  uniqueIndex('users_auth_uid_idx').on(t.authUid),
  uniqueIndex('users_identifier_hash_idx').on(t.identifierHash),
])

/**
 * Who may register while REGISTRATION=invite. Only the keyed hash of the invited email or mobile
 * number is kept, with a label the inviter types ("Sam"), never the identifier itself.
 */
export const invites = pgTable('invites', {
  identifierHash: text('identifier_hash').primaryKey(),
  kind: text('kind').$type<'email' | 'phone'>().notNull(),
  label: text('label').notNull(),
  invitedBy: uuid('invited_by').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  usedBy: uuid('used_by').references(() => users.id, { onDelete: 'set null' }),
})

// ---- Connections: MCP servers the user has wired up on the setup page ----

export const mcpTransportEnum = pgEnum('mcp_transport', ['streamable_http', 'sse', 'stdio'])
export const connectionStatusEnum = pgEnum('connection_status', [
  'pending_auth',
  'connected',
  'error',
  'disabled',
])

export const mcpServers = pgTable('mcp_servers', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** Human label, e.g. "Work Gmail" */
  label: text('label').notNull(),
  /** Catalog slug when added from the built-in catalog, e.g. "gmail", "slack". Null for custom servers. */
  catalogSlug: text('catalog_slug'),
  transport: mcpTransportEnum('transport').notNull(),
  /** URL for remote transports; command line for stdio (local mode only). */
  endpoint: text('endpoint').notNull(),
  status: connectionStatusEnum('status').notNull().default('pending_auth'),
  lastError: text('last_error'),
  /** Tools the server advertised at last handshake, cached for the policy UI. */
  advertisedTools: jsonb('advertised_tools').$type<AdvertisedTool[]>().notNull().default([]),
  lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
  ...timestamps,
}, (t) => [index('mcp_servers_user_idx').on(t.userId)])

export type AdvertisedTool = { name: string; description?: string }

/**
 * Secrets never live in the row that describes the connection. They live here, encrypted
 * with a per-user data key so a dump of this table is useless without the key material.
 * In local mode the same shape is backed by the OS keychain instead of this table.
 */
export const credentials = pgTable('credentials', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  serverId: uuid('server_id').notNull().references(() => mcpServers.id, { onDelete: 'cascade' }),
  /** "oauth2" | "api_key" | "basic" | ... describes how to present the secret */
  kind: text('kind').notNull(),
  ciphertext: text('ciphertext').notNull(),
  nonce: text('nonce').notNull(),
  keyVersion: integer('key_version').notNull().default(1),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  ...timestamps,
}, (t) => [uniqueIndex('credentials_server_kind_idx').on(t.serverId, t.kind)])

/**
 * One row per in-flight OAuth 2.1 authorization (MCP authorization spec). Short-lived: created when
 * the user clicks Authorize, deleted when the callback completes, expired after ten minutes.
 * Holds the PKCE verifier and discovery results that must survive the browser round-trip.
 */
export const oauthFlows = pgTable('oauth_flows', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  serverId: uuid('server_id').notNull().references(() => mcpServers.id, { onDelete: 'cascade' }),
  state: text('state').notNull(),
  codeVerifier: text('code_verifier'),
  discovery: jsonb('discovery').$type<unknown>(),
  /** Where to send the browser afterwards; validated against allowed origins before use */
  returnTo: text('return_to'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('oauth_flows_state_idx').on(t.state)])

// ---- Trust: per-tool policy. This is the product. ----

export const toolPolicyEnum = pgEnum('tool_policy', ['autonomous', 'ask', 'disabled'])

export const toolPolicies = pgTable('tool_policies', {
  serverId: uuid('server_id').notNull().references(() => mcpServers.id, { onDelete: 'cascade' }),
  toolName: text('tool_name').notNull(),
  policy: toolPolicyEnum('policy').notNull().default('ask'),
  ...timestamps,
}, (t) => [primaryKey({ columns: [t.serverId, t.toolName] })])

// ---- The graph: nodes and edges. Everything the agents learn lands here. ----

export const nodes = pgTable('nodes', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  /** Open vocabulary, but see NodeKind for the kinds the app understands natively. */
  kind: text('kind').notNull(),
  title: text('title').notNull(),
  summary: text('summary'),
  props: jsonb('props').$type<Record<string, unknown>>().notNull().default({}),
  embedding: vector(EMBEDDING_DIMENSIONS)('embedding'),
  ...timestamps,
}, (t) => [
  index('nodes_user_kind_idx').on(t.userId, t.kind),
])

export const edges = pgTable('edges', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  fromId: uuid('from_id').notNull().references(() => nodes.id, { onDelete: 'cascade' }),
  toId: uuid('to_id').notNull().references(() => nodes.id, { onDelete: 'cascade' }),
  relation: text('relation').notNull(),
  props: jsonb('props').$type<Record<string, unknown>>().notNull().default({}),
  ...timestamps,
}, (t) => [
  index('edges_from_idx').on(t.fromId),
  index('edges_to_idx').on(t.toId),
  uniqueIndex('edges_unique_idx').on(t.fromId, t.toId, t.relation),
])

/**
 * Provenance: where a node came from. One node may have many sources (the same meeting
 * appears in Outlook and in a Slack thread). Lets the ingestion workflows de-duplicate.
 */
export const sources = pgTable('sources', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  nodeId: uuid('node_id').notNull().references(() => nodes.id, { onDelete: 'cascade' }),
  serverId: uuid('server_id').references(() => mcpServers.id, { onDelete: 'set null' }),
  /** Stable id in the upstream system, e.g. Gmail message id, Jira key */
  externalId: text('external_id').notNull(),
  externalUrl: text('external_url'),
  /** Raw payload as fetched, for re-processing when the extractors improve */
  raw: jsonb('raw').$type<unknown>(),
  observedAt: timestamp('observed_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('sources_server_external_idx').on(t.serverId, t.externalId)])

/**
 * Ledger of every upstream item the extractor has finished with, whatever it yielded. Without it an
 * item with no commitments would be sent to the model again on every poll. `sourceKey` is the server
 * id, or "none" for items with no server, so the unique index works without nullable columns.
 */
export const ingestedItems = pgTable('ingested_items', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  sourceKey: text('source_key').notNull(),
  externalId: text('external_id').notNull(),
  /** "proposed" | "refused" | "unparseable" | "too_long" | "truncated" */
  outcome: text('outcome').notNull(),
  proposed: integer('proposed').notNull().default(0),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.sourceKey, t.externalId] })])

// ---- Commitments: the task list. A commitment is a node with scheduling and status. ----

export const commitmentStatusEnum = pgEnum('commitment_status', [
  'proposed',   // an agent extracted it; the user has not accepted it yet
  'open',
  'in_progress',
  'waiting',
  'done',
  'dropped',
])

export const commitments = pgTable('commitments', {
  nodeId: uuid('node_id').primaryKey().references(() => nodes.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  status: commitmentStatusEnum('status').notNull().default('proposed'),
  dueAt: timestamp('due_at', { withTimezone: true }),
  startsAt: timestamp('starts_at', { withTimezone: true }),
  endsAt: timestamp('ends_at', { withTimezone: true }),
  isAllDay: boolean('is_all_day').notNull().default(false),
  priority: integer('priority').notNull().default(0),
  /** Who the commitment is to (a person node), if anyone */
  owedToId: uuid('owed_to_id').references(() => nodes.id, { onDelete: 'set null' }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  ...timestamps,
}, (t) => [
  index('commitments_user_status_due_idx').on(t.userId, t.status, t.dueAt),
])

// ---- Agent actions: every outward action, proposed or taken, with its approval state ----

export const actionStatusEnum = pgEnum('action_status', [
  'proposed',
  'approved',
  'rejected',
  'executing',
  'succeeded',
  'failed',
  'undone',
])

export const agentActions = pgTable('agent_actions', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  serverId: uuid('server_id').references(() => mcpServers.id, { onDelete: 'set null' }),
  toolName: text('tool_name').notNull(),
  arguments: jsonb('arguments').$type<Record<string, unknown>>().notNull(),
  /** Why the agent wants to do this, shown to the user on approval */
  rationale: text('rationale'),
  relatedNodeId: uuid('related_node_id').references(() => nodes.id, { onDelete: 'set null' }),
  status: actionStatusEnum('status').notNull().default('proposed'),
  result: jsonb('result').$type<unknown>(),
  error: text('error'),
  temporalWorkflowId: text('temporal_workflow_id'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  executedAt: timestamp('executed_at', { withTimezone: true }),
  ...timestamps,
}, (t) => [index('agent_actions_user_status_idx').on(t.userId, t.status)])

// ---- Audit: every privileged or outward event, for the admin console and for the user's own history ----

export const auditEvents = pgTable('audit_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Null for system events (deploy markers, health checks) */
  userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
  /** Who caused it: "user", "agent:<name>", "admin:<uid>", "system" */
  actor: text('actor').notNull(),
  /** Dotted event name, e.g. "auth.login", "mcp.server.added", "action.executed" */
  event: text('event').notNull(),
  target: text('target'),
  detail: jsonb('detail').$type<Record<string, unknown>>().notNull().default({}),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('audit_events_at_idx').on(t.at), index('audit_events_user_idx').on(t.userId, t.at)])

// ---- Chat: the assistant in the right-hand column ----

export const chatRoleEnum = pgEnum('chat_role', ['user', 'assistant'])

export const chatThreads = pgTable('chat_threads', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  title: text('title').notNull().default('New chat'),
  ...timestamps,
}, (t) => [index('chat_threads_user_idx').on(t.userId, t.updatedAt)])

export const chatMessages = pgTable('chat_messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  threadId: uuid('thread_id').notNull().references(() => chatThreads.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  role: chatRoleEnum('role').notNull(),
  content: text('content').notNull(),
  /** Stopped by moderation (a user message), or replaced by the refusal (an assistant message). Never sent to the model again. */
  blocked: boolean('blocked').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('chat_messages_thread_idx').on(t.threadId, t.createdAt)])

/** Things the assistant was asked to remember across chats. Listed in its context on every turn. */
export const chatMemories = pgTable('chat_memories', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  content: text('content').notNull(),
  /** The chat it came from, if that chat still exists */
  threadId: uuid('thread_id').references(() => chatThreads.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('chat_memories_user_idx').on(t.userId, t.createdAt)])

/**
 * One row per Claude API call: who it was for, which agent, which model, the tokens and what it cost
 * (micro-dollars, priced at call time). The cost meter and the daily limits read this.
 */
export const aiUsage = pgTable('ai_usage', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Null for calls made outside any user's context */
  userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
  agent: text('agent').notNull(),
  model: text('model').notNull(),
  inputTokens: integer('input_tokens').notNull().default(0),
  cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
  cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  costMicros: bigint('cost_micros', { mode: 'number' }).notNull(),
  /** anthropic | openai | gemini | xai */
  provider: text('provider').notNull().default('anthropic'),
  /** Paid with the user's own key: shown to them, never counted against the app's allowances */
  byok: boolean('byok').notNull().default(false),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('ai_usage_user_at_idx').on(t.userId, t.at), index('ai_usage_at_idx').on(t.at)])

/**
 * A user's own API key for an AI provider, one per provider, AES-256-GCM sealed with
 * CREDENTIAL_MASTER_KEY. Never returned by the API: only its last four characters. The models the
 * agents use with it, by tier (fast, standard, best), when the user chose other than the defaults.
 */
export const llmKeys = pgTable('llm_keys', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  provider: text('provider').$type<'anthropic' | 'openai' | 'gemini' | 'xai'>().notNull(),
  keySealed: text('key_sealed').notNull(),
  last4: text('last4').notNull(),
  /** { fast?, standard?, best? } model ids */
  models: jsonb('models').notNull().default({}),
  /** When the key last answered a check, and what it said when it failed */
  checkedAt: timestamp('checked_at', { withTimezone: true }),
  lastError: text('last_error'),
  ...timestamps,
}, (t) => [uniqueIndex('llm_keys_user_provider_idx').on(t.userId, t.provider)])

// ---- Taskboards: lenses over the one graph (Filter and Focus) ----

/**
 * A Taskboard is a lens, not a silo: include rules (sources, tags, projects, people) pick items, and
 * exclude rules drop them. One mail account or calendar can feed several boards. Items that match no
 * board show on the built-in Unsorted board. Each board keeps its own squelch and ring grouping.
 */
export const taskboards = pgTable('taskboards', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  /** A group palette slot, as "group-0" … "group-9" */
  colorToken: text('color_token').notNull().default('group-0'),
  position: integer('position').notNull().default(0),
  rules: jsonb('rules').notNull().default({}),
  settings: jsonb('settings').notNull().default({}),
  ...timestamps,
}, (t) => [index('taskboards_user_idx').on(t.userId, t.position)])

export const schemaVersion = sql`1`

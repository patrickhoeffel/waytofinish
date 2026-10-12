import { and, eq, inArray, sql } from 'drizzle-orm'
import type { Db } from '@weftotum/db'
import { selfAddress } from './self'
import { commitments, edges, mcpServers, nodes, users, type SenderView, type TagView, type Tier, type TierSource } from '@weftotum/schema'

/**
 * Triage storage: which senders and messages matter. Kept to the shared graph contract:
 *   person props  tier, tierSource, tierReason
 *   message props importance, importanceReason, classifiedBy, tagged (+ contentImportance, labels, bulk, dm)
 *   tag nodes     kind 'tag', props { color, builtin }; message -tagged-> tag
 * A value set by the user (source 'user') is never overwritten by rules, history or the model.
 */
export const DEFAULT_TAGS = ['Work', 'Personal', 'Family', 'Finance', 'Travel', 'Receipts', 'Newsletters', 'Notifications', 'Promotions', 'Social', 'Security', 'Health'] as const

/** Starter descriptions for the built-in tags; editable, and read by the classifier. */
export const DEFAULT_TAG_DESCRIPTIONS: Record<(typeof DEFAULT_TAGS)[number], string> = {
  Work: 'Your job: colleagues, clients, partners, investors, and work tools.',
  Personal: 'Your own life outside work: friends, appointments, home, hobbies.',
  Family: 'Spouse, children, parents and relatives, and family logistics.',
  Finance: 'Banking, bills, invoices to pay, payroll, taxes, investments.',
  Travel: 'Flights, hotels, rental cars, itineraries, check-in and boarding.',
  Receipts: 'Order confirmations, payment receipts, shipping notices.',
  Newsletters: 'Mailing lists, digests and subscriptions you read occasionally.',
  Notifications: 'Automated alerts and updates from apps and services.',
  Promotions: 'Marketing, sales, offers and coupons.',
  Social: 'Social networks: LinkedIn, Facebook, Instagram and the like.',
  Security: 'Sign-in alerts, password and passkey changes, fraud alerts.',
  Health: 'Doctors, prescriptions, insurance claims, fitness.',
}

export type PersonTriage = { tier?: Tier | null; tierSource?: TierSource | null; tierReason?: string | null; email?: string }
export type MessageTriage = {
  importance?: Tier | null
  importanceReason?: string | null
  classifiedBy?: TierSource | null
  /** True once the classifier has looked at the message */
  tagged?: boolean
  /** What the content alone says, kept so a sender tier change can re-derive importance */
  contentImportance?: Tier | null
  /** Rule inputs captured at ingestion */
  labels?: string[]
  bulk?: boolean
  dm?: boolean
  fromEmail?: string | null
}
/** Triage keys on message props; ingestion re-writes props on each new reply, so these are restored. */
export const MESSAGE_TRIAGE_KEYS = ['importance', 'importanceReason', 'classifiedBy', 'tagged', 'contentImportance', 'labels', 'bulk', 'dm', 'fromEmail'] as const

export type UnclassifiedMessage = {
  id: string
  title: string
  from: string | null
  fromEmail: string | null
  senderId: string | null
  snippet: string
  source: string
  observedAt: string
  conversation: string | null
  labels: string[]
  bulk: boolean
  dm: boolean
}

/** User override > sender tier (important / ignore) > what the content says. */
export function effectiveImportance(sender: Tier | null | undefined, content: Tier | null | undefined): Tier | null {
  if (sender === 'important' || sender === 'ignore') return sender
  return content ?? (sender === 'sometimes' ? 'sometimes' : null)
}

export class Triage {
  constructor(private readonly db: Db, private readonly userId: string) {}

  // ---- tags ----

  async ensureDefaultTags(): Promise<void> {
    const existing = await this.db.select({ title: nodes.title }).from(nodes).where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'tag')))
    const have = new Set(existing.map((t) => t.title.toLowerCase()))
    const missing = DEFAULT_TAGS.filter((t) => !have.has(t.toLowerCase()))
    if (missing.length) await this.db.insert(nodes).values(missing.map((t) => ({ userId: this.userId, kind: 'tag', title: t, props: { color: null, builtin: true, description: DEFAULT_TAG_DESCRIPTIONS[t] } })))
    // Built-in tags made before descriptions existed get the starter text (never overwrites yours)
    const all = await this.db.select().from(nodes).where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'tag')))
    for (const t of all) {
      const pr = t.props as { builtin?: boolean; description?: string | null }
      const starter = (DEFAULT_TAG_DESCRIPTIONS as Record<string, string>)[t.title]
      if (pr.builtin && pr.description === undefined && starter) {
        await this.db.update(nodes).set({ props: { ...(t.props as object), description: starter } }).where(eq(nodes.id, t.id))
      }
    }
  }

  async listTags(): Promise<TagView[]> {
    const tags = await this.db.select().from(nodes).where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'tag')))
    if (tags.length === 0) return []
    const counts = await this.db
      .select({ id: edges.toId, n: sql<number>`count(*)` })
      .from(edges)
      .where(and(eq(edges.userId, this.userId), eq(edges.relation, 'tagged'), inArray(edges.toId, tags.map((t) => t.id))))
      .groupBy(edges.toId)
    const byId = new Map(counts.map((c) => [c.id, Number(c.n)]))
    return tags
      .map((t) => {
        const p = t.props as { color?: string | null; builtin?: boolean; description?: string | null }
        return { id: t.id, name: t.title, color: p.color ?? null, description: p.description ?? null, builtin: !!p.builtin, messages: byId.get(t.id) ?? 0 }
      })
      .sort((a, b) => b.messages - a.messages || a.name.localeCompare(b.name))
  }

  /** Finds a tag by name (case-insensitive) or creates it. */
  async tagByName(name: string, opts: { create?: boolean; builtin?: boolean } = { create: true }): Promise<{ id: string; created: boolean } | null> {
    const clean = name.trim().slice(0, 40)
    if (!clean) return null
    const [hit] = await this.db.select({ id: nodes.id }).from(nodes).where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'tag'), sql`lower(${nodes.title}) = lower(${clean})`)).limit(1)
    if (hit) return { id: hit.id, created: false }
    if (!opts.create) return null
    const [n] = await this.db.insert(nodes).values({ userId: this.userId, kind: 'tag', title: clean, props: { color: null, builtin: !!opts.builtin } }).returning()
    return n ? { id: n.id, created: true } : null
  }

  async createTag(name: string, color: string | null = null, description: string | null = null): Promise<TagView> {
    const t = await this.tagByName(name)
    if (!t) throw new Error('tag name required')
    if (color !== null || description !== null) await this.updateTag(t.id, { ...(color !== null ? { color } : {}), ...(description !== null ? { description } : {}) })
    return (await this.listTags()).find((x) => x.id === t.id)!
  }

  async updateTag(id: string, patch: { name?: string | undefined; color?: string | null | undefined; description?: string | null | undefined }): Promise<boolean> {
    const [t] = await this.db.select().from(nodes).where(and(eq(nodes.id, id), eq(nodes.userId, this.userId), eq(nodes.kind, 'tag'))).limit(1)
    if (!t) return false
    const props = {
      ...(t.props as Record<string, unknown>),
      ...(patch.color !== undefined ? { color: patch.color } : {}),
      ...(patch.description !== undefined ? { description: patch.description?.trim().slice(0, 300) || null } : {}),
    }
    await this.db.update(nodes).set({ ...(patch.name ? { title: patch.name.trim().slice(0, 40) } : {}), props, updatedAt: new Date() }).where(eq(nodes.id, id))
    return true
  }

  /**
   * Re-opens the most recent messages for tagging (after you add or change a tag description),
   * keeping any tags you set by hand. Returns how many were re-opened.
   */
  async reopenRecentForTagging(limit = 200): Promise<number> {
    const rows = await this.db
      .select({ id: nodes.id, props: nodes.props })
      .from(nodes)
      .where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'message')))
      .orderBy(sql`${nodes.props}->>'observedAt' desc`)
      .limit(limit)
    let n = 0
    for (const r of rows) {
      const p = r.props as MessageTriage & { tagsBy?: string }
      if (p.tagsBy === 'user') continue
      await this.patchMessage(r.id, { tagged: false })
      n++
    }
    return n
  }

  /** Built-in tags can be renamed or recoloured, not deleted. Returns 'builtin' when refused. */
  async deleteTag(id: string): Promise<'deleted' | 'builtin' | 'missing'> {
    const [t] = await this.db.select().from(nodes).where(and(eq(nodes.id, id), eq(nodes.userId, this.userId), eq(nodes.kind, 'tag'))).limit(1)
    if (!t) return 'missing'
    if ((t.props as { builtin?: boolean }).builtin) return 'builtin'
    await this.db.delete(nodes).where(eq(nodes.id, id))
    return 'deleted'
  }

  /** Replaces a message's tags. The user's choice sticks: once 'user', automatic passes only add. */
  async setMessageTags(messageId: string, tagIds: string[], source: TierSource): Promise<boolean> {
    const msg = await this.message(messageId)
    if (!msg) return false
    const owned = tagIds.length
      ? await this.db.select({ id: nodes.id }).from(nodes).where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'tag'), inArray(nodes.id, tagIds)))
      : []
    const keep = owned.map((t) => t.id)
    const userTagged = (msg.props as { tagsBy?: string }).tagsBy === 'user'
    if (source === 'user' || !userTagged) {
      if (source === 'user') {
        await this.db.delete(edges).where(and(eq(edges.userId, this.userId), eq(edges.fromId, messageId), eq(edges.relation, 'tagged')))
      }
      for (const t of keep) await this.db.insert(edges).values({ userId: this.userId, fromId: messageId, toId: t, relation: 'tagged' }).onConflictDoNothing()
      await this.patchMessage(messageId, { tagged: true, ...(source === 'user' ? { tagsBy: 'user' } : {}) })
    }
    return true
  }

  async messageTagNames(messageId: string): Promise<string[]> {
    const rows = await this.db
      .select({ title: nodes.title })
      .from(edges)
      .innerJoin(nodes, eq(nodes.id, edges.toId))
      .where(and(eq(edges.userId, this.userId), eq(edges.fromId, messageId), eq(edges.relation, 'tagged')))
    return rows.map((r) => r.title)
  }

  // ---- senders ----

  /**
   * The user's own addresses and name: every connected account plus the account email and display
   * name. You are not a sender to triage.
   */
  async selfIdentity(): Promise<{ emails: Set<string>; name: string | null }> {
    const [u] = await this.db.select().from(users).where(eq(users.id, this.userId)).limit(1)
    const conns = await this.db.select({ label: mcpServers.label }).from(mcpServers).where(eq(mcpServers.userId, this.userId))
    const emails = new Set([await selfAddress(this.db, this.userId), ...conns.map((c) => c.label)].filter((e): e is string => !!e && e.includes('@')).map((e) => e.toLowerCase()))
    return { emails, name: u?.displayName?.trim().toLowerCase() || null }
  }

  async listSenders(): Promise<SenderView[]> {
    const people = await this.db.select().from(nodes).where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'person')))
    if (people.length === 0) return []
    const me = await this.selfIdentity()
    const isMe = (p: typeof people[number]) => {
      const email = ((p.props as PersonTriage).email ?? '').toLowerCase()
      return email ? me.emails.has(email) : !!me.name && p.title.trim().toLowerCase() === me.name
    }
    const sent = await this.db
      .select({ personId: edges.toId, n: sql<number>`count(*)`, last: sql<string | null>`max(${nodes.props}->>'observedAt')` })
      .from(edges)
      .innerJoin(nodes, eq(nodes.id, edges.fromId))
      .where(and(eq(edges.userId, this.userId), eq(edges.relation, 'sent_by')))
      .groupBy(edges.toId)
    const stats = new Map(sent.map((s) => [s.personId, s]))
    return people
      .map((p) => {
        const t = p.props as PersonTriage
        const st = stats.get(p.id)
        return {
          id: p.id,
          name: p.title,
          email: t.email ?? null,
          tier: t.tier ?? null,
          tierSource: t.tierSource ?? null,
          tierReason: t.tierReason ?? null,
          messages: Number(st?.n ?? 0),
          lastSeen: st?.last ?? null,
          unreviewed: t.tierSource !== 'user',
        }
      })
      .filter((s) => (s.messages > 0 || s.tierSource === 'user') && !isMe(people.find((p) => p.id === s.id)!))
      .sort((a, b) => Number(b.unreviewed) - Number(a.unreviewed) || (b.lastSeen ?? '').localeCompare(a.lastSeen ?? ''))
  }

  async sender(personId: string): Promise<PersonTriage & { id: string; name: string } | null> {
    const [p] = await this.db.select().from(nodes).where(and(eq(nodes.id, personId), eq(nodes.userId, this.userId), eq(nodes.kind, 'person'))).limit(1)
    return p ? { id: p.id, name: p.title, ...(p.props as PersonTriage) } : null
  }

  /**
   * Sets a sender's tier. Only the user may overwrite a user-set tier. Returns whether it changed.
   * When it changes, the sender's messages re-derive their importance (user-set messages excepted).
   */
  async setSenderTier(personId: string, tier: Tier, source: TierSource, reason: string | null = null): Promise<boolean> {
    const [p] = await this.db.select().from(nodes).where(and(eq(nodes.id, personId), eq(nodes.userId, this.userId), eq(nodes.kind, 'person'))).limit(1)
    if (!p) return false
    const cur = p.props as PersonTriage
    if (cur.tierSource === 'user' && source !== 'user') return false
    // Automatic sources do not downgrade each other: history beats rule beats model for the same person
    const rank: Record<TierSource, number> = { model: 1, rule: 2, history: 3, user: 4 }
    if (cur.tierSource && source !== 'user' && rank[cur.tierSource] > rank[source]) return false
    if (cur.tier === tier && cur.tierSource === source) return false
    await this.db.update(nodes).set({ props: { ...cur, tier, tierSource: source, tierReason: reason }, updatedAt: new Date() }).where(eq(nodes.id, personId))
    await this.rederiveForSender(personId)
    return true
  }

  /** Recomputes importance for every message this person sent, honouring user-set messages. */
  async rederiveForSender(personId: string): Promise<void> {
    const s = await this.sender(personId)
    const msgs = await this.db
      .select({ n: nodes })
      .from(edges)
      .innerJoin(nodes, eq(nodes.id, edges.fromId))
      .where(and(eq(edges.userId, this.userId), eq(edges.toId, personId), eq(edges.relation, 'sent_by')))
    for (const { n } of msgs) {
      const t = n.props as MessageTriage
      if (t.classifiedBy === 'user') continue
      const imp = effectiveImportance(s?.tier, t.contentImportance)
      if (!imp || imp === t.importance) continue
      await this.patchMessage(n.id, { importance: imp, importanceReason: s?.tier === imp ? `Sender is ${imp}` : t.importanceReason ?? null })
    }
  }

  // ---- messages ----

  async message(id: string) {
    const [m] = await this.db.select().from(nodes).where(and(eq(nodes.id, id), eq(nodes.userId, this.userId), eq(nodes.kind, 'message'))).limit(1)
    return m ?? null
  }

  async patchMessage(id: string, patch: Record<string, unknown>) {
    const m = await this.message(id)
    if (!m) return
    await this.db.update(nodes).set({ props: { ...(m.props as Record<string, unknown>), ...patch } }).where(eq(nodes.id, id))
  }

  /** Sets a message's importance. The user's choice is never overwritten by automatic passes. */
  async setMessageImportance(messageId: string, importance: Tier, source: TierSource, reason: string | null = null): Promise<boolean> {
    const m = await this.message(messageId)
    if (!m) return false
    const t = m.props as MessageTriage
    if (t.classifiedBy === 'user' && source !== 'user') return false
    await this.patchMessage(messageId, { importance, importanceReason: reason, classifiedBy: source, tagged: true })
    return true
  }

  /** The triage fields of a message node, to carry across an ingestion re-write of its props. */
  async triageFieldsFor(serverId: string | null, threadKey: string): Promise<Record<string, unknown> | null> {
    const [m] = await this.db
      .select({ props: nodes.props })
      .from(nodes)
      .where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'message'), sql`${nodes.props}->>'threadKey' = ${threadKey}`, sql`coalesce(${nodes.props}->>'serverId', '') = ${serverId ?? ''}`))
      .limit(1)
    if (!m) return null
    const p = m.props as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const k of [...MESSAGE_TRIAGE_KEYS, 'tagsBy']) if (p[k] !== undefined) out[k] = p[k]
    return out
  }

  /** The sender person of a message (first sent_by). */
  async senderOf(messageId: string): Promise<string | null> {
    const [e] = await this.db.select({ id: edges.toId }).from(edges).where(and(eq(edges.userId, this.userId), eq(edges.fromId, messageId), eq(edges.relation, 'sent_by'))).orderBy(sql`${edges.createdAt} desc`).limit(1)
    return e?.id ?? null
  }

  async unclassifiedMessages(limit = 60, ids?: string[]): Promise<UnclassifiedMessage[]> {
    const rows = await this.db
      .select()
      .from(nodes)
      .where(and(
        eq(nodes.userId, this.userId),
        eq(nodes.kind, 'message'),
        ids ? inArray(nodes.id, ids.length ? ids : ['00000000-0000-0000-0000-000000000000']) : sql`coalesce(${nodes.props}->>'tagged', 'false') <> 'true'`,
      ))
      .orderBy(sql`${nodes.props}->>'observedAt' desc`)
      .limit(limit)
    const out: UnclassifiedMessage[] = []
    for (const n of rows) {
      const p = n.props as MessageTriage & { from?: string | null; snippet?: string; source?: string; observedAt?: string; conversation?: string | null; channel?: { type?: string } }
      out.push({
        id: n.id,
        title: n.title,
        from: p.from ?? null,
        fromEmail: p.fromEmail ?? emailIn(p.from ?? ''),
        senderId: await this.senderOf(n.id),
        snippet: p.snippet ?? '',
        source: p.source ?? 'unknown',
        observedAt: p.observedAt ?? new Date().toISOString(),
        conversation: p.conversation ?? null,
        labels: p.labels ?? [],
        bulk: !!p.bulk,
        dm: !!p.dm || p.channel?.type === 'dm' || !!p.conversation?.startsWith('Direct message'),
      })
    }
    return out
  }

  /**
   * People the user has engaged with: they share a thread in which the user also wrote, or they are
   * the person on a task the user accepted, started or finished.
   */
  async engagedPeople(myEmails: string[]): Promise<Set<string>> {
    const mine = myEmails.map((e) => e.toLowerCase())
    const people = await this.db.select().from(nodes).where(and(eq(nodes.userId, this.userId), eq(nodes.kind, 'person')))
    const me = new Set(people.filter((p) => mine.includes(((p.props as PersonTriage).email ?? '').toLowerCase())).map((p) => p.id))
    const engaged = new Set<string>()
    if (me.size) {
      const sentBy = await this.db.select({ msg: edges.fromId, person: edges.toId }).from(edges).where(and(eq(edges.userId, this.userId), eq(edges.relation, 'sent_by')))
      const byMsg = new Map<string, string[]>()
      for (const e of sentBy) byMsg.set(e.msg, [...(byMsg.get(e.msg) ?? []), e.person])
      for (const senders of byMsg.values()) if (senders.some((s) => me.has(s))) for (const s of senders) if (!me.has(s)) engaged.add(s)
    }
    const list = await this.db
      .select({ person: edges.toId })
      .from(edges)
      .innerJoin(commitments, eq(commitments.nodeId, edges.fromId))
      .where(and(eq(edges.userId, this.userId), inArray(edges.relation, ['owed_to', 'assigned_to']), inArray(commitments.status, ['open', 'in_progress', 'waiting', 'done'])))
    for (const r of list) if (!me.has(r.person)) engaged.add(r.person)
    return engaged
  }
}

export const emailIn = (s: string): string | null => {
  const m = s.match(/<([^>]+@[^>]+)>/) ?? s.match(/([^\s<>"]+@[^\s<>"]+)/)
  return m ? m[1]!.toLowerCase() : null
}

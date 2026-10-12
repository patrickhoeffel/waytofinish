import type { CatalogEntry } from '@weftotum/schema'

type Entry = Omit<CatalogEntry, 'multiAccount' | 'available'> & Partial<Pick<CatalogEntry, 'multiAccount' | 'available'>>
const e = (x: Entry): CatalogEntry => ({ multiAccount: false, available: true, ...x })

/**
 * Built-in connector catalog shown on the setup page. Each entry is an MCP server.
 * Endpoints left empty mean the user supplies their own (self-hosted or vendor-hosted URL).
 * Poll cadence drives the Temporal ingestion schedule; 0 means the server is used for actions only.
 */
export const CATALOG: CatalogEntry[] = ([
  { slug: 'gmail', name: 'Gmail', description: 'Reads recent threads and finds commitments in them. Uses Google\'s Gmail MCP server.', transport: 'streamable_http', endpoint: 'https://gmailmcp.googleapis.com/mcp/v1', auth: 'google', multiAccount: true, pollMinutes: 5 },
  { slug: 'google-chat', name: 'Google Chat', description: 'Reads recent messages in your spaces and DMs. Uses Google\'s Chat MCP server. Google Workspace accounts only.', transport: 'streamable_http', endpoint: 'https://chatmcp.googleapis.com/mcp/v1', auth: 'google', multiAccount: true, pollMinutes: 5 },
  { slug: 'google-messages', name: 'Google Messages (SMS)', description: 'Text messages from your Android phone.', transport: 'streamable_http', endpoint: '', auth: 'none', pollMinutes: 0, available: false, note: 'Google Messages has no API or MCP server. Planned as best effort through a local companion on your Android phone.' },
  { slug: 'google-calendar', name: 'Google Calendar', description: 'Your own calendars in the calendar strip, and each meeting as a to-do. Calendars of other people that you only view are not read. Read-only.', transport: 'streamable_http', endpoint: 'https://calendarmcp.googleapis.com/mcp/v1', auth: 'google', multiAccount: true, pollMinutes: 15 },
  { slug: 'outlook', name: 'Outlook & Microsoft 365', description: 'Mail and calendar via Microsoft Graph.', transport: 'streamable_http', endpoint: '', auth: 'oauth', pollMinutes: 5 },
  { slug: 'teams', name: 'Microsoft Teams', description: 'Chats, channels, mentions.', transport: 'streamable_http', endpoint: '', auth: 'oauth', pollMinutes: 5 },
  { slug: 'slack', name: 'Slack', description: 'Threads, DMs, mentions, reminders.', transport: 'streamable_http', endpoint: '', auth: 'oauth', pollMinutes: 3 },
  { slug: 'jira', name: 'Jira', description: 'Issues assigned to you and ones you watch.', transport: 'streamable_http', endpoint: '', auth: 'oauth', pollMinutes: 10 },
  { slug: 'github', name: 'GitHub', description: 'Review requests, assigned issues, mentions.', transport: 'streamable_http', endpoint: '', auth: 'oauth', pollMinutes: 10 },
  { slug: 'asana', name: 'Asana', description: 'Tasks and projects.', transport: 'streamable_http', endpoint: '', auth: 'oauth', pollMinutes: 10 },
  { slug: 'salesforce', name: 'Salesforce', description: 'Opportunities, follow-ups, contacts.', transport: 'streamable_http', endpoint: '', auth: 'oauth', pollMinutes: 15 },
  { slug: 'sharepoint', name: 'SharePoint', description: 'Documents shared with you.', transport: 'streamable_http', endpoint: '', auth: 'oauth', pollMinutes: 30 },
  { slug: 'rss', name: 'News & RSS feeds', description: 'Feeds you follow, summarized into topics.', transport: 'streamable_http', endpoint: '', auth: 'none', pollMinutes: 30 },
  { slug: 'web', name: 'Web browsing', description: 'Fetch pages and search on your behalf.', transport: 'streamable_http', endpoint: '', auth: 'api_key', pollMinutes: 0 },
  { slug: 'custom', name: 'Custom MCP server', description: 'Any MCP server by URL or local command.', transport: 'streamable_http', endpoint: '', auth: 'oauth', pollMinutes: 0 },
] as Entry[]).map(e)

export function catalogEntry(slug: string): CatalogEntry | undefined {
  return CATALOG.find((c) => c.slug === slug)
}

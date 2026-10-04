import type { CatalogEntry } from '@weftotum/schema'

/**
 * Built-in connector catalog shown on the setup page. Each entry is an MCP server.
 * Endpoints left empty mean the user supplies their own (self-hosted or vendor-hosted URL).
 * Poll cadence drives the Temporal ingestion schedule; 0 means the server is used for actions only.
 */
export const CATALOG: CatalogEntry[] = [
  { slug: 'gmail', name: 'Gmail', description: 'Read and send mail, extract commitments from threads.', transport: 'streamable_http', endpoint: '', auth: 'oauth', pollMinutes: 5 },
  { slug: 'google-calendar', name: 'Google Calendar', description: 'Events, invites, availability.', transport: 'streamable_http', endpoint: '', auth: 'oauth', pollMinutes: 5 },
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
]

export function catalogEntry(slug: string): CatalogEntry | undefined {
  return CATALOG.find((c) => c.slug === slug)
}

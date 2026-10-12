import { Icon } from './Icon'

/**
 * What kind of source a connector is, shown as a generic type icon (not a vendor logo), so Gmail
 * and Outlook both read as email, Slack and Google Chat both as chat.
 */
const TYPE: Record<string, { icon: string; label: string }> = {
  gmail: { icon: 'mail', label: 'Email' },
  outlook: { icon: 'mail', label: 'Email' },
  'google-chat': { icon: 'chat', label: 'Chat' },
  slack: { icon: 'chat', label: 'Chat' },
  teams: { icon: 'chat', label: 'Chat' },
  'google-calendar': { icon: 'calendar', label: 'Calendar' },
  'google-messages': { icon: 'sms', label: 'Text messages' },
  jira: { icon: 'tasks', label: 'Tasks' },
  asana: { icon: 'tasks', label: 'Tasks' },
  github: { icon: 'tasks', label: 'Tasks' },
  salesforce: { icon: 'crm', label: 'CRM' },
  sharepoint: { icon: 'doc', label: 'Documents' },
  rss: { icon: 'feed', label: 'Feeds' },
  web: { icon: 'globe', label: 'Web' },
}

export const connectorType = (slug: string | null | undefined) => TYPE[slug ?? ''] ?? { icon: 'plug', label: 'Custom' }

export function ConnectorIcon({ slug, size = 'md' }: { slug: string | null | undefined; size?: 'sm' | 'md' }) {
  const t = connectorType(slug)
  return (
    <span className={`conn-icon ${size}`} role="img" aria-label={t.label} title={t.label}>
      <Icon name={t.icon} size={size === 'sm' ? 14 : 18} />
    </span>
  )
}

import { useMemo } from 'react'
import { deviceZone, zoneAbbr, zonePreference } from './zone'

/**
 * Header control for the display time zone. "Auto" follows the device, so the schedule reads in the
 * zone you are in. Changing it re-renders the app (the page keys on the zone).
 */
export function ZonePicker({ onChange }: { onChange: (pref: string) => void }) {
  const zones = useMemo(() => {
    const all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [deviceZone(), 'UTC']
    return all.map((z) => ({ z, label: `${z.replace(/_/g, ' ')} (${zoneAbbr(new Date(), z)})` }))
  }, [])
  const pref = zonePreference()
  const dev = deviceZone()
  return (
    <select aria-label="Time zone" value={pref} onChange={(e) => onChange(e.target.value)} title="Times are shown in this zone">
      <option value="auto">Auto · {dev.replace(/_/g, ' ')} ({zoneAbbr(new Date(), dev)})</option>
      {zones.map(({ z, label }) => <option key={z} value={z}>{label}</option>)}
    </select>
  )
}

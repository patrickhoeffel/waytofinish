/** A row of mutually exclusive choices, exposed as a radio group. */
export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} role="radio" aria-checked={value === o.value} className={value === o.value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

export const GROUPINGS = [
  { value: 'system' as const, label: 'System' },
  { value: 'sender' as const, label: 'People' },
  { value: 'project' as const, label: 'Project' },
]

/** Sources can also be grouped by tag (folders the classifier and you maintain). */
export const SOURCE_GROUPINGS = [...GROUPINGS, { value: 'tag' as const, label: 'Tags' }]

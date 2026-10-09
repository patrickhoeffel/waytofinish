import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import type { MeView } from '@weftotum/schema'
import { api } from '../api'

type Account = {
  /** Null until the API answers */
  me: MeView | null
  reload: () => Promise<void>
  /** Signs out of Firebase; null in local mode, where there is nothing to sign out of */
  signOut: (() => Promise<void>) | null
}

const Ctx = createContext<Account>({ me: null, reload: async () => {}, signOut: null })

/** Who is signed in, loaded once and shared by the avatar menu, About and Settings › Account */
export function AccountProvider({ children, signOut }: { children: ReactNode; signOut: (() => Promise<void>) | null }) {
  const [me, setMe] = useState<MeView | null>(null)
  const reload = useCallback(async () => { try { setMe(await api.me.get()) } catch { /* the gate has already let us in; show what we have */ } }, [])
  useEffect(() => { void reload() }, [reload])
  return <Ctx.Provider value={{ me, reload, signOut }}>{children}</Ctx.Provider>
}

export const useAccount = () => useContext(Ctx)

/** Initials for the avatar: from the name, else the email's first letter, else the last two digits */
export function initialsFor(me: Pick<MeView, 'displayName' | 'contact' | 'kind'> | null): string {
  const name = me?.displayName?.trim()
  if (name) {
    const parts = name.split(/\s+/).filter(Boolean)
    return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts.at(-1)![0] : '')).toUpperCase()
  }
  if (me?.contact && me.kind === 'email') return me.contact[0]!.toUpperCase()
  if (me?.contact && me.kind === 'phone') return me.contact.slice(-2)
  return '•'
}

/** Masks for display where the full identifier is not needed */
export function maskContact(kind: MeView['kind'], value: string | null): string {
  if (!value) return ''
  if (kind === 'email') { const [l = '', d = ''] = value.split('@'); return `${l.slice(0, 1)}•••@${d}` }
  return `${value.match(/^\+\d/)?.[0] ?? '+'}•••••${value.slice(-4)}`
}

export const providerLabel = (p: string | undefined) =>
  p === 'password' ? 'Email and password' : p === 'phone' ? 'Mobile number (text message code)' : p === 'google.com' ? 'Google' : p === 'local' ? 'None (local mode)' : p ?? 'Unknown'

/** Settings › Preferences changes the display zone; the app (which keys its routes on it) listens */
export const ZONE_CHANGED = 'weftotum:zone-changed'

import { useEffect, useState } from 'react'
import { Button, FlatList, SafeAreaView, Text, TextInput, View } from 'react-native'
import type { User } from 'firebase/auth'
import type { CommitmentView } from '@weftotum/schema'
import { THEME_PREFERENCES } from '@weftotum/ui-core'
import { firebaseConfigFromEnv, initMobileAuth, isAuthConfigured, onSession, signInWithEmail, signOut, signUpWithEmail } from './src/auth'
import { useTheme } from './src/theme'

const api = initMobileAuth(firebaseConfigFromEnv(), process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:4017')

type Theme = ReturnType<typeof useTheme>

/** Same contracts, same client, same tokens as web. Components are native. */
export default function App() {
  const theme = useTheme()
  const [user, setUser] = useState<User | null>(null)
  const [ready, setReady] = useState(!isAuthConfigured())
  useEffect(() => onSession((u) => { setUser(u); setReady(true) }), [])
  if (!ready) return <SafeAreaView style={theme.styles.root}><Text style={theme.styles.muted}>Signing in…</Text></SafeAreaView>
  if (isAuthConfigured() && !user) return <SignIn theme={theme} />
  return <Tasks theme={theme} onSignOut={isAuthConfigured() ? signOut : null} />
}

function Tasks({ theme, onSignOut }: { theme: Theme; onSignOut: (() => Promise<void>) | null }) {
  const { styles, colors } = theme
  const [items, setItems] = useState<CommitmentView[]>([])
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { api.commitments.list().then(setItems).catch((e) => setError(String(e))) }, [])
  const next = () => {
    const i = THEME_PREFERENCES.findIndex((t) => t.value === theme.pref)
    theme.choose(THEME_PREFERENCES[(i + 1) % THEME_PREFERENCES.length]!.value)
  }
  const label = THEME_PREFERENCES.find((t) => t.value === theme.pref)?.label ?? 'System'
  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.header}>
        <Text style={styles.h1}>Way To Finish</Text>
        <Button title={`Theme: ${label}`} color={colors.accent} onPress={next} />
        {onSignOut && <Button title="Sign out" color={colors.accent} onPress={() => void onSignOut()} />}
      </View>
      {error && <Text style={[styles.muted, styles.danger]}>{error}</Text>}
      <FlatList
        data={items}
        keyExtractor={(c) => c.id}
        renderItem={({ item }) => (
          <View style={[styles.card, item.status === 'proposed' && styles.proposed]}>
            <Text style={styles.title}>{item.title}</Text>
            <Text style={styles.muted}>{item.dueAt ? new Date(item.dueAt).toLocaleString() : 'no date'} · {item.status}</Text>
          </View>
        )}
        ListEmptyComponent={<Text style={styles.muted}>Nothing woven yet.</Text>}
      />
    </SafeAreaView>
  )
}

function SignIn({ theme }: { theme: Theme }) {
  const { styles, colors } = theme
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [mode, setMode] = useState<'in' | 'up'>('in')
  const [error, setError] = useState<string | null>(null)
  const submit = () =>
    (mode === 'in' ? signInWithEmail(email, password) : signUpWithEmail(email, password)).catch((e) => setError(e instanceof Error ? e.message : String(e)))
  return (
    <SafeAreaView style={styles.root}>
      <Text style={styles.h1}>Way To Finish</Text>
      <Text style={styles.muted}>Sign in to continue.</Text>
      <TextInput style={styles.input} placeholder="Email" placeholderTextColor={colors.muted} autoCapitalize="none" keyboardType="email-address" value={email} onChangeText={setEmail} />
      <TextInput style={styles.input} placeholder="Password" placeholderTextColor={colors.muted} secureTextEntry value={password} onChangeText={setPassword} />
      <Button title={mode === 'in' ? 'Sign in' : 'Create account'} color={colors.accent} onPress={submit} />
      <Button title={mode === 'in' ? 'New here? Create an account' : 'Have an account? Sign in'} color={colors.accent} onPress={() => setMode(mode === 'in' ? 'up' : 'in')} />
      {error && <Text style={[styles.muted, styles.danger]}>{error}</Text>}
    </SafeAreaView>
  )
}

import { useEffect, useState } from 'react'
import { Button, FlatList, SafeAreaView, StyleSheet, Text, TextInput, View } from 'react-native'
import type { User } from 'firebase/auth'
import type { CommitmentView } from '@weftotum/schema'
import { tokens } from '@weftotum/ui-core'
import { firebaseConfigFromEnv, initMobileAuth, isAuthConfigured, onSession, signInWithEmail, signOut, signUpWithEmail } from './src/auth'

const api = initMobileAuth(firebaseConfigFromEnv(), process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:4017')

/** Same contracts, same client, same tokens as web. Components are native. */
export default function App() {
  const [user, setUser] = useState<User | null>(null)
  const [ready, setReady] = useState(!isAuthConfigured())
  useEffect(() => onSession((u) => { setUser(u); setReady(true) }), [])
  if (!ready) return <SafeAreaView style={styles.root}><Text style={styles.muted}>Signing in…</Text></SafeAreaView>
  if (isAuthConfigured() && !user) return <SignIn />
  return <Tasks onSignOut={isAuthConfigured() ? signOut : null} />
}

function Tasks({ onSignOut }: { onSignOut: (() => Promise<void>) | null }) {
  const [items, setItems] = useState<CommitmentView[]>([])
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { api.commitments.list().then(setItems).catch((e) => setError(String(e))) }, [])
  return (
    <SafeAreaView style={styles.root}>
      <View style={styles.header}>
        <Text style={styles.h1}>Weftotum</Text>
        {onSignOut && <Button title="Sign out" onPress={() => void onSignOut()} />}
      </View>
      {error && <Text style={styles.muted}>{error}</Text>}
      <FlatList
        data={items}
        keyExtractor={(c) => c.id}
        renderItem={({ item }) => (
          <View style={styles.card}>
            <Text style={styles.title}>{item.title}</Text>
            <Text style={styles.muted}>{item.dueAt ? new Date(item.dueAt).toLocaleString() : 'no date'} · {item.status}</Text>
          </View>
        )}
        ListEmptyComponent={<Text style={styles.muted}>Nothing woven yet.</Text>}
      />
    </SafeAreaView>
  )
}

function SignIn() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [mode, setMode] = useState<'in' | 'up'>('in')
  const [error, setError] = useState<string | null>(null)
  const submit = () =>
    (mode === 'in' ? signInWithEmail(email, password) : signUpWithEmail(email, password)).catch((e) => setError(e instanceof Error ? e.message : String(e)))
  return (
    <SafeAreaView style={styles.root}>
      <Text style={styles.h1}>Weftotum</Text>
      <Text style={styles.muted}>Sign in to continue.</Text>
      <TextInput style={styles.input} placeholder="Email" autoCapitalize="none" keyboardType="email-address" value={email} onChangeText={setEmail} />
      <TextInput style={styles.input} placeholder="Password" secureTextEntry value={password} onChangeText={setPassword} />
      <Button title={mode === 'in' ? 'Sign in' : 'Create account'} onPress={submit} />
      <Button title={mode === 'in' ? 'New here? Create an account' : 'Have an account? Sign in'} onPress={() => setMode(mode === 'in' ? 'up' : 'in')} />
      {error && <Text style={[styles.muted, { color: tokens.color.light.danger }]}>{error}</Text>}
    </SafeAreaView>
  )
}

const c = tokens.color.light
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: c.bg, padding: tokens.space.md },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: tokens.space.md },
  h1: { fontSize: 20, fontWeight: '600', color: c.ink },
  card: { backgroundColor: c.surface, borderColor: c.line, borderWidth: 1, borderRadius: tokens.radius.md, padding: tokens.space.md, marginBottom: tokens.space.sm },
  title: { color: c.ink, fontSize: 16 },
  muted: { color: c.muted, fontSize: 13, marginTop: 4 },
  input: { backgroundColor: c.surface, borderColor: c.line, borderWidth: 1, borderRadius: tokens.radius.sm, padding: 10, marginVertical: 6, color: c.ink },
})

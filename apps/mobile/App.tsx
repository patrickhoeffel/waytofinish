import { useEffect, useState } from 'react'
import { FlatList, SafeAreaView, StyleSheet, Text, View } from 'react-native'
import type { CommitmentView } from '@weftotum/schema'
import { ApiClient, tokens } from '@weftotum/ui-core'

const api = new ApiClient(process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:4017', async () => null)

/** Same contracts, same client, same tokens as web. Components are native. */
export default function App() {
  const [items, setItems] = useState<CommitmentView[]>([])
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { api.commitments.list().then(setItems).catch((e) => setError(String(e))) }, [])
  return (
    <SafeAreaView style={styles.root}>
      <Text style={styles.h1}>Weftotum</Text>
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

const c = tokens.color.light
const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: c.bg, padding: tokens.space.md },
  h1: { fontSize: 20, fontWeight: '600', color: c.ink, marginBottom: tokens.space.md },
  card: { backgroundColor: c.surface, borderColor: c.line, borderWidth: 1, borderRadius: tokens.radius.md, padding: tokens.space.md, marginBottom: tokens.space.sm },
  title: { color: c.ink, fontSize: 16 },
  muted: { color: c.muted, fontSize: 13, marginTop: 4 },
})

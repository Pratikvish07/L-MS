import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';

import { ErrorBanner } from '@/components/common/ErrorBanner';
import { AppHeader } from '@/components/layout/AppHeader';
import { colors } from '@/constants/theme';
import { useAuth } from '@/hooks/useAuth';
import { markNotificationRead, subscribeToNotifications, type AppNotification } from '@/services/notifications.service';
import { goBack } from '@/utils/navigation';

/** Notifications for faculty (uploads, failures) and students (new lectures in their batch). */
export default function NotificationsScreen() {
  const { user } = useAuth();
  const [rows, setRows] = useState<AppNotification[]>([]);
  const [error, setError] = useState<string | null>(null);
  const isStudent = user?.role === 'student';

  useEffect(() => {
    if (!user) return;
    const batch = isStudent && user.courseId && user.batchId ? { courseId: user.courseId, batchId: user.batchId } : null;
    return subscribeToNotifications(user.uid, batch, (next) => { setRows(next); setError(null); }, (e) => setError(e.message));
  }, [user, isStudent]);

  const open = (item: AppNotification) => {
    if (item.personal && !item.read) markNotificationRead(item.id).catch(() => undefined);
    if (item.recordingId && !isStudent) router.push({ pathname: '/recording-details/[id]', params: { id: item.recordingId } });
  };

  return (
    <View style={styles.screen}>
      <AppHeader title="Notifications" left={{ icon: 'arrow-back', label: 'Back', onPress: () => goBack(isStudent ? '/student' : '/dashboard') }} />
      {error && <View style={{ padding: 16 }}><ErrorBanner message={error} /></View>}
      <FlatList
        data={rows}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.list}
        ListEmptyComponent={<Text style={styles.empty}>No notifications yet.</Text>}
        renderItem={({ item }) => (
          <Pressable accessibilityRole="button" onPress={() => open(item)} style={[styles.item, !item.read && styles.unread]}>
            <Text style={styles.title}>{item.title}</Text>
            <Text style={styles.message}>{item.message}</Text>
            <Text style={styles.time}>{item.createdAt ? new Date(item.createdAt).toLocaleString() : ''}</Text>
          </Pressable>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface },
  list: { padding: 16, gap: 10 },
  empty: { textAlign: 'center', color: colors.textMuted, marginTop: 40 },
  item: { padding: 14, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.white, gap: 4 },
  unread: { borderColor: colors.primary },
  title: { fontSize: 15, fontWeight: '700', color: colors.text },
  message: { fontSize: 14, color: colors.text },
  time: { fontSize: 12, color: colors.textMuted },
});

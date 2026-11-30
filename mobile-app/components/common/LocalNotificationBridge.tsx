import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';

import { useAuth } from '@/hooks/useAuth';
import { subscribeToNotifications } from '@/services/notifications.service';
import { showLocalNotification } from '@/services/push.service';

/**
 * Shows a phone notification for each new notification record (lecture uploaded, upload failed,
 * new lecture for the batch) while the app is running. Records that existed before the app
 * started, and already-read ones, are not shown again. Replaces push delivery, which needs
 * Cloud Functions; nothing arrives while the app is closed.
 */
export function LocalNotificationBridge() {
  const { user } = useAuth();
  const seen = useRef(new Set<string>());

  const uid = user?.uid ?? '';
  const role = user?.role ?? '';
  const active = user?.active === true;
  const courseId = user?.courseId ?? '';
  const batchId = user?.batchId ?? '';

  useEffect(() => {
    if (Platform.OS === 'web' || !uid || !active || role === 'mount' || role === 'admin') return;
    // Everything delivered in the first seconds is the existing backlog, not news. (Comparing
    // createdAt with this phone's clock would break when another device's clock is off.)
    const warmupUntil = Date.now() + 4_000;
    seen.current = new Set();
    const batch = role === 'student' && courseId && batchId ? { courseId, batchId } : null;
    return subscribeToNotifications(uid, batch, (rows) => {
      const backlog = Date.now() < warmupUntil;
      for (const row of rows) {
        if (seen.current.has(row.id)) continue;
        seen.current.add(row.id);
        if (!backlog && !(row.personal && row.read)) {
          void showLocalNotification(row.title, row.message, { notificationId: row.id, recordingId: row.recordingId });
        }
      }
    }, () => undefined);
  }, [uid, role, active, courseId, batchId]);

  return null;
}

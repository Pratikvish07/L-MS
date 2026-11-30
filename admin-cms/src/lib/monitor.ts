import { collection, deleteField, doc, getDocs, limit, onSnapshot, orderBy, query, runTransaction, serverTimestamp, where } from 'firebase/firestore';
import { useEffect } from 'react';

import { firebaseAuth, firestore } from './firebase';
import { currentSettings } from './settings';

const now = () => new Date().toISOString();
const RUN_EVERY_MS = 5 * 60_000;

/**
 * Replaces the monitorRecordingPipeline Cloud Function while an administrator or the webmaster has
 * the portal open: raises each overdue upload and each silent classroom phone ONCE (a transaction
 * claims the marker field first, so two open portals never duplicate an alert). When nobody has the
 * portal open, nothing is checked.
 */
async function runChecks(role: 'admin' | 'webmaster') {
  const actor = firebaseAuth.currentUser;
  if (!actor) return;
  const settings = currentSettings();
  const nowMs = Date.now();
  const audit = (action: string, entityType: string, entityId: string, meta: Record<string, unknown>) => ({
    actorUid: actor.uid, actorEmail: actor.email ?? '', source: 'admin-cms-monitor', action, entityType, entityId, result: 'error', meta, at: serverTimestamp(),
  });
  const note = (fields: Record<string, unknown>) => ({ status: 'published', read: false, createdAt: now(), createdBy: actor.uid, ...fields });

  const waiting = await getDocs(query(collection(firestore, 'recordings'), where('status', 'in', ['saved_locally', 'uploading', 'failed'])));
  for (const item of waiting.docs) {
    const row = item.data();
    if (row.uploadOverdueNotifiedAt) continue;
    const since = Date.parse(String(row.endedAt || row.updatedAt || row.createdAt || ''));
    if (!Number.isFinite(since) || nowMs - since < settings.uploadAlertHours * 3_600_000) continue;
    const message = `“${row.topic || 'Lecture'}” has not uploaded after ${settings.uploadAlertHours} hours. Check that the classroom phone is on Wi-Fi with the app open.`;
    await runTransaction(firestore, async (tx) => {
      const fresh = await tx.get(item.ref);
      if (!fresh.exists() || fresh.get('uploadOverdueNotifiedAt')) return;
      tx.update(item.ref, { uploadOverdueNotifiedAt: now() });
      tx.set(doc(collection(firestore, 'notifications')), note({ kind: 'upload_overdue', audience: 'admins', recordingId: item.id, title: 'Upload overdue', message }));
      // Teachers' notifications are admin-only writes (the webmaster sees no people data).
      if (role === 'admin' && row.facultyUid) tx.set(doc(collection(firestore, 'notifications')), note({ kind: 'upload_overdue', audience: 'user', userUid: row.facultyUid, recordingId: item.id, title: 'Upload overdue', message }));
      tx.set(doc(collection(firestore, 'auditLogs')), audit('recording.upload_overdue', 'recording', item.id, { status: row.status ?? '' }));
    }).catch(() => undefined);
  }

  const devices = await getDocs(collection(firestore, 'devices'));
  for (const item of devices.docs) {
    const row = item.data();
    const silent = nowMs - Number(row.lastHeartbeat ?? 0) > settings.deviceOfflineMinutes * 60_000;
    const busy = ['recording', 'paused', 'saving', 'uploading'].includes(String(row.state ?? ''));
    if (silent && !row.offlineNotifiedAt) {
      await runTransaction(firestore, async (tx) => {
        const fresh = await tx.get(item.ref);
        if (!fresh.exists() || fresh.get('offlineNotifiedAt')) return;
        tx.update(item.ref, { offlineNotifiedAt: now() });
        tx.set(doc(collection(firestore, 'notifications')), note({
          kind: busy ? 'device_lost' : 'device_offline', audience: 'admins', deviceId: item.id,
          title: busy ? 'Classroom phone lost while recording' : 'Classroom phone offline',
          message: `${row.deviceName || 'A classroom phone'}${row.classroomName ? ` in ${row.classroomName}` : ''} stopped reporting${busy ? ` during “${row.state}”` : ''}.`.slice(0, 400),
        }));
        tx.set(doc(collection(firestore, 'auditLogs')), audit('device.offline', 'device', item.id, { lastState: row.state ?? '' }));
      }).catch(() => undefined);
    } else if (!silent && row.offlineNotifiedAt) {
      await runTransaction(firestore, async (tx) => { tx.update(item.ref, { offlineNotifiedAt: deleteField() }); }).catch(() => undefined);
    }
  }
}

/** Runs the checks now and every 5 minutes while the portal is open. */
export function useAlertMonitor(role: 'admin' | 'webmaster' | null) {
  useEffect(() => {
    if (!role) return;
    const run = () => { void runChecks(role).catch(() => undefined); };
    const first = window.setTimeout(run, 10_000); // let the store and settings load first
    const timer = window.setInterval(run, RUN_EVERY_MS);
    return () => { window.clearTimeout(first); window.clearInterval(timer); };
  }, [role]);
}

export interface AdminAlert { id: string; title: string; message: string; createdAt: string }

/** Latest alert records for administrators (needs the audience + createdAt index). */
export function subscribeAdminAlerts(onData: (rows: AdminAlert[]) => void) {
  return onSnapshot(query(collection(firestore, 'notifications'), where('audience', '==', 'admins'), orderBy('createdAt', 'desc'), limit(10)), (snapshot) => {
    onData(snapshot.docs.map((item) => ({ id: item.id, title: String(item.get('title') ?? ''), message: String(item.get('message') ?? ''), createdAt: String(item.get('createdAt') ?? '') })));
  }, () => onData([]));
}

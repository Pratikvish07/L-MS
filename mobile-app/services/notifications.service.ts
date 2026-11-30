import { collection, doc, limit, onSnapshot, query, updateDoc, where } from 'firebase/firestore';
import { firestore } from './firebase';

/** In-app notifications written by the Cloud Functions (SRS 4.15). */
export interface AppNotification {
  id: string;
  title: string;
  message: string;
  recordingId: string;
  createdAt: string;
  read: boolean;
  /** Batch announcements are shared, so they have no per-user read flag. */
  personal: boolean;
}

function map(id: string, row: Record<string, any>, personal: boolean): AppNotification {
  return {
    id, personal,
    title: String(row.title ?? ''), message: String(row.message ?? ''), recordingId: String(row.recordingId ?? ''),
    createdAt: String(row.createdAt ?? ''), read: personal ? row.read === true : true,
  };
}

/** Notifications for this user, plus their batch's announcements for students. Newest first. */
export function subscribeToNotifications(
  uid: string,
  batch: { courseId: string; batchId: string } | null,
  onData: (rows: AppNotification[]) => void,
  onError: (error: Error) => void,
) {
  let personal: AppNotification[] = [];
  let shared: AppNotification[] = [];
  const emit = () => onData([...personal, ...shared].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  const stops = [
    onSnapshot(query(collection(firestore, 'notifications'), where('userUid', '==', uid), limit(100)), (s) => {
      personal = s.docs.map((d) => map(d.id, d.data(), true));
      emit();
    }, onError),
  ];
  if (batch?.courseId && batch.batchId) {
    stops.push(onSnapshot(query(collection(firestore, 'notifications'), where('audience', '==', 'batch'), where('courseId', '==', batch.courseId), where('batchId', '==', batch.batchId), limit(100)), (s) => {
      shared = s.docs.map((d) => map(d.id, d.data(), false));
      emit();
    }, onError));
  }
  return () => stops.forEach((stop) => stop());
}

export const markNotificationRead = (id: string) => updateDoc(doc(firestore, 'notifications', id), { read: true });

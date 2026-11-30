import { doc, writeBatch } from 'firebase/firestore';

import { logAudit } from './audit';
import { firebaseAuth, firestore } from './firebase';

export interface WakeResult { requested: number }

/**
 * Ping classroom phones (replaces the wakeMountPhones Cloud Function). Writes
 * devices/{uid}.wakeRequestedAt; a phone whose app is running answers within seconds by echoing it
 * in wakeAckFor. This cannot wake a phone whose screen is off or whose app is paused: that needs
 * a push notification, which needs a server.
 */
export async function wakeMountPhones(mountUids: string[]) {
  const uids = [...new Set(mountUids)].filter(Boolean);
  if (!uids.length) return { requested: 0 };
  const requestedAt = Date.now();
  const by = firebaseAuth.currentUser?.uid ?? '';
  const batch = writeBatch(firestore);
  uids.forEach((uid) => batch.update(doc(firestore, 'devices', uid), { wakeRequestedAt: requestedAt, wakeRequestedBy: by }));
  await batch.commit();
  logAudit('device.ping_requested', 'device', uids.length === 1 ? uids[0] : 'all', { count: uids.length });
  return { requested: uids.length };
}

export const WAKE_ANSWER_MS = 90_000;

/** Did the phone answer the last ping? */
export function wakeState(device: { wakeRequestedAt: number; wakeAckFor: number }, now: number): 'none' | 'answered' | 'waiting' | 'no_answer' {
  if (!device.wakeRequestedAt) return 'none';
  if (device.wakeAckFor === device.wakeRequestedAt) return 'answered';
  return now - device.wakeRequestedAt < WAKE_ANSWER_MS ? 'waiting' : 'no_answer';
}

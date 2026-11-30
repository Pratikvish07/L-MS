import { addDoc, collection, serverTimestamp } from 'firebase/firestore';
import { Platform } from 'react-native';
import { firebaseAuth, firestore } from './firebase';

/**
 * Append-only audit trail (SRS 6.6, FR-AUTH-008, NFR-SEC-006). The Firestore rules only allow
 * creating entries as yourself with the server time; nobody can edit or delete them.
 * Audit writes never block or fail the action being audited.
 */
export function logAudit(action: string, entityType: string, entityId: string, meta: Record<string, unknown> = {}, result: 'ok' | 'error' = 'ok') {
  const actor = firebaseAuth.currentUser;
  if (!actor) return;
  addDoc(collection(firestore, 'auditLogs'), {
    actorUid: actor.uid,
    actorEmail: actor.email ?? '',
    source: `mobile-${Platform.OS}`,
    action,
    entityType,
    entityId,
    result,
    meta,
    at: serverTimestamp(),
  }).catch(() => undefined);
}

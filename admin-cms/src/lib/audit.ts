import { addDoc, collection, limit, onSnapshot, orderBy, query, serverTimestamp, type Timestamp } from 'firebase/firestore';

import { firebaseAuth, firestore } from './firebase';

/**
 * Append-only audit trail (SRS 6.6, FR-AUTH-008, NFR-SEC-006). Firestore rules allow only
 * creating entries as yourself with the server time; nobody can change or delete them.
 * An audit write never blocks or fails the action it describes.
 */
export interface AuditEntry {
  id: string;
  actorUid: string;
  actorEmail: string;
  source: string;
  action: string;
  entityType: string;
  entityId: string;
  result: 'ok' | 'error';
  meta: Record<string, unknown>;
  at: string;
}

export function logAudit(action: string, entityType: string, entityId: string, meta: Record<string, unknown> = {}, result: 'ok' | 'error' = 'ok') {
  const actor = firebaseAuth.currentUser;
  if (!actor) return;
  addDoc(collection(firestore, 'auditLogs'), {
    actorUid: actor.uid, actorEmail: actor.email ?? '', source: 'admin-cms',
    action, entityType, entityId, result, meta, at: serverTimestamp(),
  }).catch(() => undefined);
}

export function subscribeAuditLogs(max: number, onData: (rows: AuditEntry[]) => void, onError: (error: Error) => void) {
  return onSnapshot(query(collection(firestore, 'auditLogs'), orderBy('at', 'desc'), limit(max)), (snapshot) => {
    onData(snapshot.docs.map((item) => {
      const row = item.data();
      const at = row.at as Timestamp | null;
      return {
        id: item.id, actorUid: String(row.actorUid ?? ''), actorEmail: String(row.actorEmail ?? ''), source: String(row.source ?? ''),
        action: String(row.action ?? ''), entityType: String(row.entityType ?? ''), entityId: String(row.entityId ?? ''),
        result: row.result === 'error' ? 'error' : 'ok', meta: (row.meta ?? {}) as Record<string, unknown>,
        at: at?.toDate ? at.toDate().toISOString() : '',
      };
    }));
  }, onError);
}

import { doc, onSnapshot, setDoc } from 'firebase/firestore';

import { logAudit } from './audit';
import { firestore } from './firebase';

/** settings/lms — read by the mobile apps, the Cloud Functions and the Firestore rules. */
export interface LmsSettings {
  /** Publish lectures to students as soon as the upload is verified. Off = admin review first. */
  autoPublish: boolean;
  /** Classroom phones refuse to start a recording below this much free space. */
  minFreeStorageMb: number;
  /** Uploads not finished after this many hours are flagged. */
  uploadAlertHours: number;
  /** A classroom phone silent for longer than this is shown offline. */
  deviceOfflineMinutes: number;
  /** Classroom phones refuse to record unless a USB microphone is plugged in. */
  requireUsbMic: boolean;
  /** Camera the classroom phones record with. */
  recordingCamera: 'front' | 'back';
  /** Delivery channels besides in-app notifications (SRS 4.15). */
  notifyPush: boolean;
  notifyEmail: boolean;
  notifySms: boolean;
  /** Comma-separated addresses / numbers that receive admin alerts by email / SMS. */
  alertEmails: string;
  alertPhones: string;
}

type BoolKey = 'autoPublish' | 'requireUsbMic' | 'notifyPush' | 'notifyEmail' | 'notifySms';
export type NumberKey = 'minFreeStorageMb' | 'uploadAlertHours' | 'deviceOfflineMinutes';
export type FlagKey = BoolKey;

export const DEFAULT_SETTINGS: LmsSettings = {
  autoPublish: true, minFreeStorageMb: 1024, uploadAlertHours: 6, deviceOfflineMinutes: 5,
  requireUsbMic: false, recordingCamera: 'front', notifyPush: true, notifyEmail: false, notifySms: false, alertEmails: '', alertPhones: '',
};

function normalise(row: Record<string, unknown>): LmsSettings {
  const positive = (value: unknown, fallback: number) => (Number(value) > 0 ? Number(value) : fallback);
  return {
    autoPublish: row.autoPublish !== false,
    minFreeStorageMb: positive(row.minFreeStorageMb, DEFAULT_SETTINGS.minFreeStorageMb),
    uploadAlertHours: positive(row.uploadAlertHours, DEFAULT_SETTINGS.uploadAlertHours),
    deviceOfflineMinutes: positive(row.deviceOfflineMinutes, DEFAULT_SETTINGS.deviceOfflineMinutes),
    requireUsbMic: row.requireUsbMic === true,
    recordingCamera: row.recordingCamera === 'back' ? 'back' : 'front',
    notifyPush: row.notifyPush !== false,
    notifyEmail: row.notifyEmail === true,
    notifySms: row.notifySms === true,
    alertEmails: String(row.alertEmails ?? ''),
    alertPhones: String(row.alertPhones ?? ''),
  };
}

let current: LmsSettings = DEFAULT_SETTINGS;
/** Latest settings seen by subscribeSettings (defaults until the first snapshot). */
export const currentSettings = () => current;

/**
 * Policy lives in settings/lms (every app reads it). Alert contacts live in settings/alerts,
 * which only admins and the webmaster can read, so students never see phone numbers or emails.
 */
export function subscribeSettings(onData: (settings: LmsSettings) => void, onError: (error: Error) => void) {
  let policy: Record<string, unknown> = {};
  let contacts: Record<string, unknown> = {};
  const emit = () => { current = normalise({ ...policy, ...contacts }); onData(current); };
  const stopPolicy = onSnapshot(doc(firestore, 'settings', 'lms'), (snapshot) => { policy = snapshot.exists() ? snapshot.data() : {}; emit(); }, onError);
  const stopContacts = onSnapshot(doc(firestore, 'settings', 'alerts'), (snapshot) => { contacts = snapshot.exists() ? snapshot.data() : {}; emit(); }, () => undefined);
  return () => { stopPolicy(); stopContacts(); };
}

export async function saveSettings(next: LmsSettings) {
  const before = current;
  const { alertEmails, alertPhones, ...policy } = next;
  const updatedAt = new Date().toISOString();
  await Promise.all([
    setDoc(doc(firestore, 'settings', 'lms'), { ...policy, updatedAt }, { merge: true }),
    setDoc(doc(firestore, 'settings', 'alerts'), { alertEmails: alertEmails.trim(), alertPhones: alertPhones.trim(), updatedAt }, { merge: true }),
  ]);
  logAudit('settings.updated', 'settings', 'lms', { before, after: next });
}

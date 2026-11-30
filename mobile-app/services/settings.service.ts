import { doc, getDoc, onSnapshot } from 'firebase/firestore';
import { firestore } from './firebase';

/**
 * Institution-wide settings the admin edits in Admin CMS → Settings (settings/lms).
 * Missing fields fall back to the defaults below, so a project without the document behaves as before.
 */
export interface LmsSettings {
  /** SRS 4.6 step 11: publish lectures to students as soon as the upload is verified. Off = admin review first. */
  autoPublish: boolean;
  /** Below this, the classroom phone refuses to start a new recording (SRS 9.3). */
  minFreeStorageMb: number;
  /** Uploads not finished after this many hours are flagged to the admin (FR-UP-008). */
  uploadAlertHours: number;
  /** Refuse to record unless a USB microphone is plugged into the classroom phone (SRS 9.2). */
  requireUsbMic: boolean;
  /** Camera the classroom phone records with (Admin CMS → Settings). */
  recordingCamera: 'front' | 'back';
}

export const DEFAULT_SETTINGS: LmsSettings = { autoPublish: true, minFreeStorageMb: 1024, uploadAlertHours: 6, requireUsbMic: false, recordingCamera: 'front' };

let cached: { at: number; value: LmsSettings } | null = null;

export async function getLmsSettings(): Promise<LmsSettings> {
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.value;
  try {
    const snapshot = await getDoc(doc(firestore, 'settings', 'lms'));
    const row = snapshot.exists() ? snapshot.data() : {};
    const value: LmsSettings = {
      autoPublish: row.autoPublish !== false,
      requireUsbMic: row.requireUsbMic === true,
      recordingCamera: row.recordingCamera === 'back' ? 'back' : 'front',
      minFreeStorageMb: Number(row.minFreeStorageMb) > 0 ? Number(row.minFreeStorageMb) : DEFAULT_SETTINGS.minFreeStorageMb,
      uploadAlertHours: Number(row.uploadAlertHours) > 0 ? Number(row.uploadAlertHours) : DEFAULT_SETTINGS.uploadAlertHours,
    };
    cached = { at: Date.now(), value };
    return value;
  } catch {
    return cached?.value ?? DEFAULT_SETTINGS;
  }
}

/** Live camera choice, so an admin change reaches a mounted phone without touching it. */
export function subscribeRecordingCamera(onCamera: (camera: 'front' | 'back') => void) {
  return onSnapshot(doc(firestore, 'settings', 'lms'), (snapshot) => {
    onCamera(snapshot.get('recordingCamera') === 'back' ? 'back' : 'front');
  }, () => undefined);
}

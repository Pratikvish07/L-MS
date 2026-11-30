import { Camera } from 'expo-camera';
import Constants from 'expo-constants';
import { doc, onSnapshot, setDoc } from 'firebase/firestore';
import { Platform } from 'react-native';

import { usbMicStatus } from '@/modules/usb-audio';
import type { MountState } from '@/types/pairing.types';
import { availableBytes, listLocalRecordings } from './local-recordings.service';
import { firestore } from './firebase';
import { getLmsSettings } from './settings.service';

/**
 * Classroom recorder registry (SRS 4.4 / 6.3): devices/{mountUid}, written only by that phone.
 * The admin's Recorder Devices and System Health pages read it, whether or not a faculty
 * member is controlling the phone.
 */
export type StorageStatus = 'ok' | 'low' | 'critical';
export type MicStatus = 'granted' | 'denied' | 'undetermined' | 'unknown';

/** Set once per app launch, so the admin can see unexpected restarts (FR-DEV-014). */
const bootedAt = new Date().toISOString();

let lastError = '';
let lastErrorAt = '';
/** Remember the latest recorder error; it is sent with the next heartbeat. */
export function reportDeviceError(message: string) {
  lastError = message.slice(0, 300);
  lastErrorAt = new Date().toISOString();
}

async function micStatus(): Promise<MicStatus> {
  try {
    const permission = await Camera.getMicrophonePermissionsAsync();
    return permission.granted ? 'granted' : permission.status === 'denied' ? 'denied' : 'undetermined';
  } catch {
    return 'unknown';
  }
}

export async function reportDeviceHealth(input: {
  mountUid: string;
  deviceName: string;
  email: string;
  classroomId: string;
  classroomName: string;
  state: MountState;
  sessionId: string;
  facultyUid: string;
  /** Echo of the admin's wakeRequestedAt this heartbeat answers (Recorder Devices → Ping). */
  wakeAckFor?: number;
}) {
  const [settings, queue, mic] = await Promise.all([
    getLmsSettings(),
    listLocalRecordings().catch(() => []),
    micStatus(),
  ]);
  const freeBytes = availableBytes();
  const usbMic = usbMicStatus();
  const minFree = settings.minFreeStorageMb * 1024 * 1024;
  const storageStatus: StorageStatus = freeBytes <= 0 ? 'ok' : freeBytes < minFree ? 'critical' : freeBytes < minFree * 3 ? 'low' : 'ok';
  await setDoc(doc(firestore, 'devices', input.mountUid), {
    mountUid: input.mountUid,
    deviceName: input.deviceName,
    accountEmail: input.email,
    platform: Platform.OS,
    osVersion: String(Platform.Version ?? ''),
    appVersion: Constants.expoConfig?.version ?? '',
    classroomId: input.classroomId,
    classroomName: input.classroomName,
    state: input.state,
    sessionId: input.sessionId,
    controlledBy: input.facultyUid,
    freeBytes,
    storageStatus,
    micPermission: mic,
    usbMic: usbMic.status,
    usbMicName: usbMic.name,
    pendingUploads: queue.filter((entry) => !entry.uploaded).length,
    failedUploads: queue.filter((entry) => !entry.uploaded && entry.lastError).length,
    lastError,
    lastErrorAt,
    bootedAt,
    lastHeartbeat: Date.now(),
    ...(input.wakeAckFor ? { wakeAckFor: input.wakeAckFor, wakeAckAt: Date.now() } : {}),
  }, { merge: true });
}

/**
 * The admin's ping (Recorder Devices → Ping) is a write to devices/{mountUid}.wakeRequestedAt.
 * The running app answers it; a phone whose app is paused cannot (see the admin page note).
 */
export function subscribeToWakeRequests(mountUid: string, onRequest: (requestedAt: number) => void) {
  return onSnapshot(doc(firestore, 'devices', mountUid), (snapshot) => {
    const requestedAt = Number(snapshot.get('wakeRequestedAt') ?? 0);
    const answered = Number(snapshot.get('wakeAckFor') ?? 0);
    if (requestedAt > 0 && requestedAt !== answered) onRequest(requestedAt);
  }, () => undefined);
}

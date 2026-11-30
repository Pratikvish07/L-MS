import { collection, deleteDoc, doc, getDoc, onSnapshot, query, runTransaction, serverTimestamp, setDoc, updateDoc, where, writeBatch } from 'firebase/firestore';
import { config } from '@/constants/config';
import type { AppUser } from '@/types/auth.types';
import type { ActiveSession, CommandType, DeviceCommand, MountStatus, Pairing } from '@/types/pairing.types';
import { createPairingCode, createSessionId } from '@/utils/id';
import { logAudit } from './audit.service';
import { firestore } from './firebase';
import { logRecordingEvent } from './recording.service';

const TAKEOVER_SILENCE_MS = 2 * 60_000;

function mapPairing(id: string, value: Record<string, any>): Pairing {
  return {
    mountUid: String(value.mountUid ?? id),
    facultyUid: String(value.facultyUid ?? ''),
    facultyName: String(value.facultyName ?? ''),
    deviceName: String(value.deviceName ?? 'Mount device'),
    code: String(value.code ?? ''),
    pairedAt: String(value.pairedAt ?? ''),
    command: value.command ?? null,
    session: value.session ?? null,
    mountStatus: value.mountStatus ?? null,
  };
}

export async function createPairingCodeForMount(mount: AppUser, deviceName: string) {
  const code = createPairingCode();
  const expiresAt = Date.now() + config.pairingCodeTtlSeconds * 1000;
  await setDoc(doc(firestore, 'pairingCodes', code), { mountUid: mount.uid, deviceName, used: false, expiresAt });
  return { code, expiresAt };
}

export function deletePairingCode(code: string) {
  return deleteDoc(doc(firestore, 'pairingCodes', code)).catch(() => undefined);
}

export function subscribeToMountPairing(mountUid: string, onData: (pairing: Pairing | null, fromCache: boolean) => void, onError: (error: Error) => void) {
  return onSnapshot(doc(firestore, 'pairings', mountUid), (snapshot) => {
    onData(snapshot.exists() ? mapPairing(snapshot.id, snapshot.data()) : null, snapshot.metadata.fromCache);
  }, onError);
}

export async function reportMountStatus(mountUid: string, status: MountStatus) {
  await updateDoc(doc(firestore, 'pairings', mountUid), { mountStatus: status });
}

export async function releaseSession(mountUid: string) {
  await updateDoc(doc(firestore, 'pairings', mountUid), { session: null });
}

export async function claimPairingCode(faculty: AppUser, code: string): Promise<Pairing> {
  if (!isRegisteredFaculty(faculty)) throw new Error(NOT_REGISTERED_MESSAGE);
  const codeRef = doc(firestore, 'pairingCodes', code);
  const codeSnapshot = await getDoc(codeRef);
  if (!codeSnapshot.exists()) throw new Error('That control code is invalid or expired.');
  const codeRow = codeSnapshot.data();
  if (codeRow.used || Number(codeRow.expiresAt) <= Date.now()) throw new Error('That control code is invalid or expired.');

  const mountUid = String(codeRow.mountUid);
  const pairingRef = doc(firestore, 'pairings', mountUid);
  const currentSnapshot = await getDoc(pairingRef);
  const current = currentSnapshot.exists() ? currentSnapshot.data() : null;
  if (current && current.facultyUid !== faculty.uid) {
    const busy = ['recording', 'paused', 'saving'].includes(String(current.mountStatus?.state ?? ''));
    const silent = Date.now() - Number(current.mountStatus?.lastSeen ?? 0) > TAKEOVER_SILENCE_MS;
    if (busy && !silent) throw new Error(`Control was refused. The classroom phone is recording for ${current.facultyName || 'another faculty member'}.`);
  }

  const pairing: Pairing = {
    mountUid,
    facultyUid: faculty.uid,
    facultyName: faculty.displayName,
    deviceName: String(codeRow.deviceName ?? 'Mount device'),
    code,
    pairedAt: new Date().toISOString(),
    command: null,
    session: null,
    mountStatus: current?.mountStatus ?? null,
  };
  await runTransaction(firestore, async (transaction) => {
    const latestCode = await transaction.get(codeRef);
    if (!latestCode.exists() || latestCode.data().used || Number(latestCode.data().expiresAt) <= Date.now()) throw new Error('That control code is invalid or expired.');
    transaction.update(codeRef, { used: true, claimedBy: faculty.uid });
    transaction.set(pairingRef, pairing);
  });
  logAudit('device.paired', 'device', mountUid, { deviceName: pairing.deviceName });
  return pairing;
}

/** A faculty account the admin registered: Role Master role + Instructor ID (enforced again in the rules). */
export function isRegisteredFaculty(user: AppUser) {
  return user.role === 'faculty' && user.active && Boolean(user.roleId?.trim()) && Boolean(user.facultyId?.trim());
}
export const NOT_REGISTERED_MESSAGE = 'Your faculty account is not registered yet, so it cannot connect to a classroom recorder. Ask the administrator to give you a faculty role and an Instructor ID in User Manager.';

/** Printed classroom QR payload: finetuition://classroom?c=<classroomId>&k=<key>. */
export function parseClassroomQr(data: string): { classroomId: string; key: string } | null {
  const match = data.trim().match(/^finetuition:\/\/classroom\?c=([A-Za-z0-9_-]+)&k=([a-f0-9]{32,64})$/);
  return match ? { classroomId: match[1], key: match[2] } : null;
}

/**
 * Take control of the classroom phone locked to a classroom by scanning that room's printed QR
 * (the phone itself can be mounted out of reach). Only registered faculty are allowed.
 */
export async function claimClassroomQr(faculty: AppUser, classroomId: string, key: string): Promise<Pairing> {
  if (!isRegisteredFaculty(faculty)) throw new Error(NOT_REGISTERED_MESSAGE);
  const classroom = await getDoc(doc(firestore, 'classrooms', classroomId));
  if (!classroom.exists() || classroom.get('active') === false) throw new Error('This classroom QR is not valid. Ask the administrator for a new one.');
  const mountUid = String(classroom.get('mountId') ?? '');
  const roomName = String(classroom.get('roomNo') ?? 'this classroom');
  if (!mountUid) throw new Error(`No classroom phone is assigned to ${roomName}. Ask the administrator to set it in Classroom Master.`);

  const pairingRef = doc(firestore, 'pairings', mountUid);
  const currentSnapshot = await getDoc(pairingRef);
  const current = currentSnapshot.exists() ? currentSnapshot.data() : null;
  if (current && current.facultyUid !== faculty.uid) {
    const busy = ['recording', 'paused', 'saving'].includes(String(current.mountStatus?.state ?? ''));
    const silent = Date.now() - Number(current.mountStatus?.lastSeen ?? 0) > TAKEOVER_SILENCE_MS;
    if (busy && !silent) throw new Error(`Control was refused. The classroom phone is recording for ${current.facultyName || 'another faculty member'}.`);
  }
  const device = await getDoc(doc(firestore, 'devices', mountUid)).catch(() => null);
  const pairing: Pairing = {
    mountUid,
    facultyUid: faculty.uid,
    facultyName: faculty.displayName,
    deviceName: String(device?.get('deviceName') ?? current?.deviceName ?? `${roomName} recorder`),
    code: '',
    pairedAt: new Date().toISOString(),
    command: null,
    session: null,
    mountStatus: current?.mountStatus ?? null,
  };
  // The claim (with the key) and the pairing are one batch: the rules check the key on the claim
  // and require the claim in the same write as the pairing. The key never goes into the pairing.
  const batch = writeBatch(firestore);
  batch.set(doc(firestore, 'qrClaims', faculty.uid), { classroomId, mountUid, key, at: serverTimestamp() });
  batch.set(pairingRef, pairing);
  try {
    await batch.commit();
  } catch (error) {
    if ((error as { code?: string }).code === 'permission-denied') {
      throw new Error('Connection refused. The classroom QR may have been replaced (ask the administrator for the current one), or your faculty account is not registered.');
    }
    throw error;
  }
  logAudit('device.paired', 'device', mountUid, { deviceName: pairing.deviceName, via: 'classroom_qr', classroomId });
  return pairing;
}

export function subscribeToFacultyPairings(facultyUid: string, onData: (pairings: Pairing[]) => void, onError: (error: Error) => void) {
  return onSnapshot(query(collection(firestore, 'pairings'), where('facultyUid', '==', facultyUid)), (snapshot) => {
    onData(snapshot.docs.map((item) => mapPairing(item.id, item.data())));
  }, onError);
}

export function assignSession(mountUid: string, session: ActiveSession | null) {
  return updateDoc(doc(firestore, 'pairings', mountUid), { session });
}

export async function sendCommand(faculty: AppUser, mountUid: string, type: CommandType, sessionId: string): Promise<DeviceCommand> {
  const command: DeviceCommand = { id: createSessionId(), type, sessionId, issuedBy: faculty.uid, issuedAt: Date.now() };
  await updateDoc(doc(firestore, 'pairings', mountUid), { command });
  if (type === 'flip_camera') {
    logAudit('device.camera_switch_requested', 'device', mountUid, { commandId: command.id });
    return command;
  }
  const event = type === 'start' ? 'start_requested' : type === 'stop' ? 'stop_requested' : 'upload_retry_requested';
  logRecordingEvent(sessionId, event).catch(() => undefined);
  logAudit(`recording.${event}`, 'recording', sessionId, { mountUid, commandId: command.id });
  return command;
}

export function unpair(mountUid: string) {
  logAudit('device.unpaired', 'device', mountUid);
  return deleteDoc(doc(firestore, 'pairings', mountUid));
}

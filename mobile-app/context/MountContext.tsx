import Constants from 'expo-constants';
import { router } from 'expo-router';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import { onWakePush } from '@/services/push.service';

import { useCurrentUser } from '@/hooks/useAuth';
import { availableBytes, cleanupUploadedRecordings } from '@/services/local-recordings.service';
import { retryPendingUploads } from '@/services/storage.service';
import { reportDeviceError, reportDeviceHealth, subscribeToWakeRequests } from '@/services/device-registry.service';
import { releaseSession, reportMountStatus, subscribeToMountPairing, unpair } from '@/services/pairing.service';
import { logRecordingEvent } from '@/services/recording.service';
import {
  MOUNT_HEARTBEAT_MS,
  START_COMMAND_MAX_AGE_MS,
  type DeviceCommand,
  type MountState,
  type MountStatus,
  type Pairing,
} from '@/types/pairing.types';

export type CommandResult = { ok: true } | { ok: false; message: string };
export type CommandHandler = (command: DeviceCommand) => Promise<CommandResult>;

interface MountContextValue {
  pairing: Pairing | null;
  loaded: boolean;
  /** False until the pairing has been loaded. */
  connected: boolean;
  error: string | null;
  deviceName: string;
  setLocalState: (state: MountState, sessionId?: string) => void;
  /** The camera screen reports which camera it uses, so the teacher's phone can show it. */
  setCamera: (camera: 'front' | 'back') => void;
  /** The camera screen registers itself to execute start/stop commands. */
  registerCommandHandler: (handler: CommandHandler | null) => void;
  releaseSession: () => Promise<void>;
  unpairDevice: () => Promise<void>;
}

const MountContext = createContext<MountContextValue | null>(null);

export function useMount() {
  const ctx = useContext(MountContext);
  if (!ctx) throw new Error('useMount must be used inside <MountProvider>.');
  return ctx;
}

export function MountProvider({ children }: { children: ReactNode }) {
  const user = useCurrentUser();
  const deviceName = Constants.deviceName ? `${Constants.deviceName}` : 'Mount device';

  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pairingRef = useRef<Pairing | null>(null);
  const handlerRef = useRef<CommandHandler | null>(null);
  const handledCommandRef = useRef<string | null>(null);
  const statusRef = useRef<Omit<MountStatus, 'lastSeen' | 'freeBytes'>>({
    state: 'idle',
    sessionId: '',
    ackCommandId: '',
    ackResult: '',
    ackMessage: '',
    classroomId: user.classroomId ?? '',
    classroomName: user.classroomName ?? '',
  });
  // Keep the reported room in step with the admin's assignment.
  statusRef.current.classroomId = user.classroomId ?? '';
  statusRef.current.classroomName = user.classroomName ?? '';

  // Safety limit: at most one status write every 5 s. Extra calls inside that window are
  // merged into one trailing write, so a future bug can never flood Firestore.
  const lastPushRef = useRef(0);
  const pendingPushRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pushStatus = useCallback(() => {
    if (!pairingRef.current) return;
    const send = () => {
      pendingPushRef.current = null;
      if (!pairingRef.current) return;
      lastPushRef.current = Date.now();
      reportMountStatus(user.uid, { ...statusRef.current, lastSeen: Date.now(), freeBytes: availableBytes() }).catch(
        (e: Error) => setError(e.message),
      );
    };
    const wait = 5_000 - (Date.now() - lastPushRef.current);
    if (wait <= 0) send();
    else if (!pendingPushRef.current) pendingPushRef.current = setTimeout(send, wait);
  }, [user.uid]);
  useEffect(() => () => { if (pendingPushRef.current) clearTimeout(pendingPushRef.current); }, []);

  // Device registry (devices/{uid}): health for the admin, sent even while no faculty controls this phone.
  // Same safety limit as above: at most one write every 5 s.
  const lastDevicePushRef = useRef(0);
  const pendingDevicePushRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Admin ping waiting to be answered with the next heartbeat.
  const wakeAckRef = useRef(0);
  const pushDevice = useCallback(() => {
    if (user.role !== 'mount') return;
    const send = () => {
      pendingDevicePushRef.current = null;
      lastDevicePushRef.current = Date.now();
      const answering = wakeAckRef.current;
      reportDeviceHealth({
        mountUid: user.uid,
        deviceName,
        email: user.email,
        classroomId: user.classroomId ?? '',
        classroomName: user.classroomName ?? '',
        state: statusRef.current.state,
        sessionId: statusRef.current.sessionId,
        facultyUid: pairingRef.current?.facultyUid ?? '',
        wakeAckFor: answering || undefined,
      }).then(() => { if (wakeAckRef.current === answering) wakeAckRef.current = 0; }).catch(() => undefined);
    };
    const wait = 5_000 - (Date.now() - lastDevicePushRef.current);
    if (wait <= 0) send();
    else if (!pendingDevicePushRef.current) pendingDevicePushRef.current = setTimeout(send, wait);
  }, [user.role, user.uid, user.email, user.classroomId, user.classroomName, deviceName]);
  useEffect(() => {
    pushDevice();
    const timer = setInterval(pushDevice, MOUNT_HEARTBEAT_MS);
    const sub = AppState.addEventListener('change', (state) => { if (state === 'active') pushDevice(); });
    // Admin pressed Wake: answer at once so the admin sees the phone respond.
    const stopWake = onWakePush(() => { lastDevicePushRef.current = 0; pushDevice(); });
    // Admin Ping (a Firestore write; works without Cloud Functions): answer at once.
    const stopPing = user.role === 'mount'
      ? subscribeToWakeRequests(user.uid, (requestedAt) => { wakeAckRef.current = requestedAt; lastDevicePushRef.current = 0; pushDevice(); })
      : () => undefined;
    return () => {
      clearInterval(timer);
      sub.remove();
      stopWake();
      stopPing();
      if (pendingDevicePushRef.current) clearTimeout(pendingDevicePushRef.current);
    };
  }, [pushDevice, user.role, user.uid]);

  // Remove videos whose upload was verified in an earlier run.
  useEffect(() => {
    cleanupUploadedRecordings().catch(() => undefined);
  }, []);

  // The Mount Phone is an unattended recorder: recover its durable queue after
  // a restart/foreground event and retry periodically after network failures.
  useEffect(() => {
    if (user.role !== 'mount') return;
    const retry = () => { retryPendingUploads().catch(() => undefined); };
    retry();
    const timer = setInterval(retry, 30_000);
    const sub = AppState.addEventListener('change', (state) => { if (state === 'active') retry(); });
    return () => { clearInterval(timer); sub.remove(); };
  }, [user.role]);

  useEffect(() => {
    return subscribeToMountPairing(
      user.uid,
      (next, fromCache) => {
        const wasPaired = !!pairingRef.current;
        pairingRef.current = next;
        setPairing(next);
        setConnected(!fromCache);
        setLoaded(true);
        setError(null);
        if (next && handledCommandRef.current === null) {
          // Resume from the last acknowledged command so nothing runs twice after a restart.
          handledCommandRef.current = next.mountStatus?.ackCommandId ?? '';
          statusRef.current.ackCommandId = handledCommandRef.current;
        }
        if (next && !wasPaired) pushStatus();
        if (!next) handledCommandRef.current = null;
      },
      (e) => {
        setError(e.message);
        setLoaded(true);
      },
    );
  }, [user.uid, pushStatus]);

  // Heartbeat so the faculty phone can show "Connected".
  useEffect(() => {
    if (!pairing) return;
    const timer = setInterval(pushStatus, MOUNT_HEARTBEAT_MS);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') pushStatus();
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [pairing ? pairing.mountUid : null, pushStatus]); // eslint-disable-line react-hooks/exhaustive-deps

  const acknowledge = useCallback(
    (commandId: string, result: CommandResult) => {
      statusRef.current = {
        ...statusRef.current,
        ackCommandId: commandId,
        ackResult: result.ok ? 'ok' : 'rejected',
        ackMessage: result.ok ? '' : result.message,
      };
      pushStatus();
      if (!result.ok) {
        reportDeviceError(result.message);
        pushDevice();
      }
    },
    [pushStatus, pushDevice],
  );

  // Execute each new command exactly once.
  const command = pairing?.command ?? null;
  useEffect(() => {
    const current = pairingRef.current;
    if (!command || !current) return;
    if (command.id === handledCommandRef.current) return;
    handledCommandRef.current = command.id;
    if (command.type === 'start') logRecordingEvent(command.sessionId, 'device_initializing').catch(() => undefined);

    (async (): Promise<CommandResult> => {
      if (command.issuedBy !== current.facultyUid) return { ok: false, message: 'Command not from the paired faculty.' };
      if (command.type === 'start' && Date.now() - command.issuedAt > START_COMMAND_MAX_AGE_MS) {
        return { ok: false, message: 'Start command expired before it reached the mount phone. Send it again.' };
      }
      if (command.type === 'retry_upload') {
        if (['recording', 'paused', 'saving', 'uploading'].includes(statusRef.current.state)) {
          return { ok: false, message: 'Mount phone is busy. Try again when it is idle.' };
        }
        router.push({ pathname: '/upload', params: { sessionId: command.sessionId } });
        return { ok: true };
      }
      if (command.type === 'start' && !handlerRef.current) return { ok: false, message: 'Camera not initialized. Open the Mount Phone camera screen.' };
      if (command.type === 'stop' && !handlerRef.current) return { ok: false, message: 'Mount Phone disconnected. Reconnect the camera before stopping.' };
      if (command.type === 'flip_camera' && !handlerRef.current) return { ok: false, message: 'The classroom phone camera screen is not open yet. Try again in a few seconds.' };
      if (!handlerRef.current) return { ok: false, message: 'Mount Phone disconnected.' };
      return handlerRef.current(command);
    })()
      .catch((e: unknown): CommandResult => ({ ok: false, message: e instanceof Error ? e.message : String(e) }))
      .then((result) => {
        acknowledge(command.id, result);
        // The faculty phone shows the reason; the lecture history keeps it too (SRS 9.1 / 9.2).
        if (!result.ok && command.type === 'start') logRecordingEvent(command.sessionId, 'start_rejected', result.message).catch(() => undefined);
      });
  }, [command, acknowledge]);

  // These must stay the same function across pairing updates: screens use them in effect
  // dependencies, and a new function per snapshot caused a write -> snapshot -> write loop.
  const setLocalState = useCallback((state: MountState, sessionId?: string) => {
    const nextSessionId = sessionId ?? statusRef.current.sessionId;
    // Nothing changed: no write (the heartbeat keeps "last seen" fresh).
    if (statusRef.current.state === state && statusRef.current.sessionId === nextSessionId) return;
    statusRef.current = { ...statusRef.current, state, sessionId: nextSessionId };
    pushStatus();
    pushDevice();
  }, [pushStatus, pushDevice]);
  const setCamera = useCallback((camera: 'front' | 'back') => {
    if (statusRef.current.camera === camera) return;
    statusRef.current = { ...statusRef.current, camera };
    pushStatus();
  }, [pushStatus]);
  const registerCommandHandler = useCallback((handler: CommandHandler | null) => {
    handlerRef.current = handler;
  }, []);
  const releaseCurrentSession = useCallback(async () => {
    if (pairingRef.current?.session) await releaseSession(user.uid);
  }, [user.uid]);
  const unpairDevice = useCallback(async () => {
    await unpair(user.uid);
  }, [user.uid]);

  const value = useMemo<MountContextValue>(
    () => ({ pairing, loaded, connected, error, deviceName, setLocalState, setCamera, registerCommandHandler, releaseSession: releaseCurrentSession, unpairDevice }),
    [pairing, loaded, connected, error, deviceName, setLocalState, setCamera, registerCommandHandler, releaseCurrentSession, unpairDevice],
  );

  return <MountContext.Provider value={value}>{children}</MountContext.Provider>;
}

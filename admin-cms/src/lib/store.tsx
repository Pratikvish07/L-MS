import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';

import {
  subscribeChapters,
  subscribeClassrooms,
  subscribeDegrees,
  subscribeMountDevices,
  subscribeRecordings,
  subscribeStreams,
  subscribeSubjects,
  subscribeUsers,
  subscribeBatches,
  subscribeDeviceRegistry,
} from './firebase-data';
import { DEFAULT_SETTINGS, subscribeSettings, type LmsSettings } from './settings';
import type { AppUser, Batch, Chapter, Classroom, Degree, DeviceHealth, MountDevice, Recording, Stream, Subject } from './types';

interface StoreValue {
  recordings: Recording[];
  users: AppUser[];
  batches: Batch[];
  classrooms: Classroom[];
  degrees: Degree[];
  streams: Stream[];
  subjects: Subject[];
  /** Chapters by subject ID. */
  chapters: Map<string, Chapter[]>;
  devices: MountDevice[];
  /** devices/{uid}: health reported by every classroom phone, paired or not. */
  deviceHealth: DeviceHealth[];
  settings: LmsSettings;
  loading: boolean;
  error: string | null;
  /** Set while the external video server is failing; cleared when it recovers. */
  videoApiError: string | null;
}

const StoreContext = createContext<StoreValue | null>(null);

export function useStore() {
  const ctx = useContext(StoreContext);
  if (!ctx) throw new Error('useStore must be used inside <StoreProvider>.');
  return ctx;
}

/** One set of real-time listeners shared by every CMS page. */
/** scope 'webmaster': only what the technical pages need; people records are not loaded (SRS 3.4). */
export function StoreProvider({ children, scope = 'admin' }: { children: ReactNode; scope?: 'admin' | 'webmaster' }) {
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [users, setUsers] = useState<AppUser[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [classrooms, setClassrooms] = useState<Classroom[]>([]);
  const [degrees, setDegrees] = useState<Degree[]>([]);
  const [streams, setStreams] = useState<Stream[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [chapters, setChapters] = useState<Map<string, Chapter[]>>(new Map());
  const [devices, setDevices] = useState<MountDevice[]>([]);
  const [deviceHealth, setDeviceHealth] = useState<DeviceHealth[]>([]);
  const [settings, setSettings] = useState<LmsSettings>(DEFAULT_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [videoApiError, setVideoApiError] = useState<string | null>(null);

  useEffect(() => {
    const onError = (e: Error) => setError(e.message);
    const unsubs = [
      subscribeRecordings((r) => {
        setRecordings(r);
        setLoading(false);
      }, (e) => {
        onError(e);
        setLoading(false);
      }, setVideoApiError),
      ...(scope === 'admin' ? [subscribeUsers(setUsers, onError)] : []),
      subscribeBatches(setBatches, onError),
      subscribeClassrooms(setClassrooms, onError),
      subscribeDegrees(setDegrees, onError),
      subscribeStreams(setStreams, onError),
      subscribeSubjects(setSubjects, onError),
      subscribeChapters(setChapters, onError),
      subscribeMountDevices(setDevices, onError),
      // Missing rules/collection on an older project must not block the CMS: ignore errors here.
      subscribeDeviceRegistry(setDeviceHealth, () => setDeviceHealth([])),
      subscribeSettings(setSettings, () => undefined),
    ];
    return () => unsubs.forEach((u) => u());
  }, [scope]);

  return (
    <StoreContext.Provider value={{ recordings, users, batches, classrooms, degrees, streams, subjects, chapters, devices, deviceHealth, settings, loading, error, videoApiError }}>
      {children}
    </StoreContext.Provider>
  );
}

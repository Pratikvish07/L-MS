import { deleteApp, getApp, initializeApp } from 'firebase/app';
import { createUserWithEmailAndPassword, getAuth, inMemoryPersistence, updateProfile } from 'firebase/auth';
import { addDoc, arrayUnion, collection, deleteDoc, doc, getDocs, onSnapshot, setDoc, updateDoc } from 'firebase/firestore';

import { logAudit } from './audit';
import { currentSettings } from './settings';

import { toIso } from './format';
import { firebaseAuth, firestore } from './firebase';
import { deleteApiVideo, getApiVideos, type ApiVideo } from './video-api';
import type { AppUser, Batch, Chapter, Classroom, DeviceCondition, DeviceHealth, Degree, MountDevice, Recording, RecordingStatus, StatusEvent, Stream, Subject, UserRole } from './types';

type Row = Record<string, any>;
type Unsubscribe = () => void;
type OnError = (error: Error) => void;
const now = () => new Date().toISOString();
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true });

function splitTitle(title: string) {
  const match = /^(.*) - ([0-9a-f-]{36})$/i.exec(title);
  return match ? { topic: match[1], sessionId: match[2] } : { topic: title, sessionId: '' };
}

let apiVideos: ApiVideo[] = [];
let metadataRows: Record<string, Row> = {};
let editRows: Record<string, Partial<Recording>> = {};
let apiLoaded = false;
let recordingListener: ((rows: Recording[]) => void) | null = null;

function toRecording(id: string, metadata: Row, video?: ApiVideo): Recording {
  const { topic: titleTopic, sessionId: parsedSessionId } = splitTitle(video?.title ?? '');
  const createdAt = toIso(video?.created_at ?? metadata.createdAt ?? '');
  const videoUrl = video?.video_url ?? (Array.isArray(metadata.partFileIds) ? String(metadata.partFileIds[0] ?? '') : '');
  // The video API is the source of truth: if it has the file, the upload worked, even when the
  // final "uploaded" save to Firestore was lost (e.g. quota block) and Firestore still says failed.
  const savedStatus = String(metadata.status ?? '');
  const apiConfirmed = !!video && savedStatus !== 'uploaded' && savedStatus !== 'published';
  return {
    id, sessionId: String(metadata.sessionId ?? (parsedSessionId || id)),
    courseId: String(metadata.courseId ?? ''), courseName: String(metadata.courseName ?? ''),
    batchId: String(metadata.batchId ?? ''), batchName: String(metadata.batchName ?? ''),
    lectureNumber: String(metadata.lectureNumber ?? ''),
    facultyUid: String(metadata.facultyUid ?? ''), mountUid: String(metadata.mountUid ?? ''),
    classroomId: String(metadata.classroomId ?? ''), classroomName: String(metadata.classroomName ?? ''),
    facultyId: String(metadata.facultyId ?? ''), facultyName: String(metadata.facultyName ?? ''),
    degreeId: String(metadata.degreeId ?? ''), degreeName: String(metadata.degreeName ?? ''),
    streamId: String(metadata.streamId ?? ''), streamName: String(metadata.streamName ?? ''), year: Number(metadata.year ?? 0),
    subjectId: String(metadata.subjectId ?? ''), subjectName: String(metadata.subjectName ?? ''),
    className: String(metadata.className ?? ''), chapter: String(metadata.chapter ?? ''), topic: String(metadata.topic ?? (titleTopic || 'Untitled lecture')),
    recordedAt: toIso(metadata.recordedAt ?? createdAt), durationSeconds: Number(video?.duration ?? metadata.durationSeconds ?? 0) || 0,
    fileSizeBytes: Number(metadata.fileSizeBytes ?? 0) || 0, mimeType: String(video?.mime_type ?? metadata.mimeType ?? ''),
    storagePath: videoUrl, videoApiId: video ? String(video.id) : String(metadata.videoApiId ?? ''), partFileIds: videoUrl ? [videoUrl] : [],
    thumbnailPath: video?.thumbnail_url ?? '',
    status: (apiConfirmed ? 'uploaded' : (metadata.status ?? (video ? 'uploaded' : 'ready'))) as RecordingStatus,
    publicationStatus: (apiConfirmed || metadata.publicationStatus === 'published' ? 'published' : 'unpublished') as 'published' | 'unpublished',
    uploadProgress: apiConfirmed ? 100 : Number(metadata.uploadProgress ?? (video ? 100 : 0)), errorMessage: apiConfirmed ? '' : String(metadata.errorMessage ?? ''), notes: String(metadata.notes ?? ''),
    startedAt: toIso(metadata.startedAt), endedAt: toIso(metadata.endedAt), uploadedAt: toIso(metadata.uploadedAt ?? (video ? createdAt : '')),
    publishedAt: toIso(metadata.publishedAt), createdAt, updatedAt: toIso(metadata.updatedAt ?? video?.updated_at ?? createdAt),
    statusHistory: Array.isArray(metadata.statusHistory)
      ? (metadata.statusHistory as Row[]).map((e): StatusEvent => ({ event: String(e.event ?? ''), at: toIso(e.at), ...(e.detail ? { detail: String(e.detail) } : {}) })).sort((a, b) => a.at.localeCompare(b.at))
      : [],
  } satisfies Recording;
}

/** Every video on the video API (with its Firestore details) plus lectures whose video is not uploaded yet. */
function mappedRecordings(): Recording[] {
  const matched = new Set<string>();
  const fromApi = apiVideos.map((video) => {
    const id = String(video.id);
    const { sessionId: parsedSessionId } = splitTitle(video.title ?? '');
    const entry = Object.entries(metadataRows).find(([, row]) => String(row.videoApiId ?? '') === id || (parsedSessionId && String(row.sessionId ?? '') === parsedSessionId));
    if (entry) matched.add(entry[0]);
    return toRecording(id, { ...(entry?.[1] ?? {}), ...(editRows[id] ?? {}) }, video);
  });
  const notUploaded = Object.entries(metadataRows).filter(([docId]) => !matched.has(docId)).map(([docId, row]) => toRecording(docId, row));
  // One card per lecture: if the same lecture reached the video server more than once, keep the
  // copy Firestore points to (videoApiId), else the newest. Extra copies stay in Video Library.
  const bySession = new Map<string, Recording>();
  for (const rec of fromApi) {
    const key = rec.sessionId || rec.id;
    const kept = bySession.get(key);
    const linked = (r: Recording) => String(metadataRows[r.sessionId]?.videoApiId ?? '') === r.videoApiId;
    if (!kept || (linked(rec) && !linked(kept)) || (linked(rec) === linked(kept) && rec.createdAt > kept.createdAt)) bySession.set(key, rec);
  }
  return [...bySession.values(), ...notUploaded].sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
}
// Lectures whose video is on the video server but Firestore missed the "uploaded" save
// (e.g. during a quota block). They are repaired once, so the instructor and student apps,
// which read Firestore, show them as uploaded too. Each ID is tried at most once per page load.
const repaired = new Set<string>();
function repairLostUploads() {
  for (const video of apiVideos) {
    const { sessionId } = splitTitle(video.title ?? '');
    const row = sessionId ? metadataRows[sessionId] : undefined;
    if (!row || repaired.has(sessionId)) continue;
    const status = String(row.status ?? '');
    if (status === 'uploaded' || status === 'published') continue;
    if (status === 'recording' || status === 'paused') continue; // still in progress elsewhere
    repaired.add(sessionId);
    const url = String(video.video_url ?? video.video_path ?? '');
    // Same publication policy as a normal upload (Settings -> publish automatically).
    const publish = currentSettings().autoPublish;
    void updateDoc(doc(firestore, 'recordings', sessionId), {
      status: 'uploaded', uploadProgress: 100, errorMessage: null, videoApiId: String(video.id),
      ...(url ? { partFileIds: [url] } : {}), uploadedAt: toIso(video.created_at ?? '') || now(),
      ...(publish ? { publicationStatus: 'published', publishedAt: now() } : {}), updatedAt: now(),
      statusHistory: arrayUnion({ event: publish ? 'published' : 'ready_for_review', at: now(), detail: 'Upload confirmed by the video server' }),
    }).catch(() => undefined);
  }
}
function emitRecordings() { repairLostUploads(); recordingListener?.(mappedRecordings()); }

/** onVideoApiStatus: a message while the video server fails, null once it works again. */
export function subscribeRecordings(onData: (rows: Recording[]) => void, onError: OnError, onVideoApiStatus?: (message: string | null) => void): Unsubscribe {
  let active = true;
  recordingListener = onData;
  const refreshApi = async () => {
    try {
      apiVideos = await getApiVideos();
      if (!active) return;
      apiLoaded = true;
      emitRecordings();
      onVideoApiStatus?.(null);
    } catch (error) {
      if (!active) return;
      // Video server down or slow: still show every lecture from Firestore (using the
      // last video list we had), say what happened, and keep retrying every 30 s.
      apiLoaded = true;
      emitRecordings();
      const detail = error instanceof Error ? error.message : String(error);
      onVideoApiStatus?.(`The video server is not responding right now (${detail}). Lecture details still show; videos may be missing or not play. Retrying automatically every 30 seconds.`);
    }
  };
  const stopRecords = onSnapshot(collection(firestore, 'recordings'), (snapshot) => {
    metadataRows = Object.fromEntries(snapshot.docs.map((item) => [item.id, item.data()]));
    if (apiLoaded) emitRecordings();
  }, onError);
  const stopEdits = onSnapshot(collection(firestore, 'recordingEdits'), (snapshot) => {
    editRows = Object.fromEntries(snapshot.docs.map((item) => [item.id, item.data() as Partial<Recording>]));
    if (apiLoaded) emitRecordings();
  }, onError);
  void refreshApi();
  const timer = window.setInterval(() => void refreshApi(), 30_000);
  return () => { active = false; recordingListener = null; stopRecords(); stopEdits(); window.clearInterval(timer); };
}

async function saveRecordingFields(recording: Recording, fields: Partial<Recording>, event?: string) {
  const match = Object.entries(metadataRows).find(([docId, row]) => docId === recording.id || String(row.videoApiId ?? '') === recording.id || String(row.sessionId ?? '') === recording.sessionId);
  const history = event ? { statusHistory: arrayUnion({ event, at: now(), detail: 'Admin' }) } : {};
  if (match) await updateDoc(doc(firestore, 'recordings', match[0]), { ...fields, ...history, updatedAt: now() });
  else await setDoc(doc(firestore, 'recordingEdits', recording.id), { ...editRows[recording.id], ...fields, updatedAt: now() }, { merge: true });
}
export async function publishRecording(recording: Recording, publish: boolean) {
  if (publish && !['uploaded', 'published', 'archived'].includes(recording.status)) throw new Error('Only uploaded recordings can be published.');
  logAudit(publish ? 'recording.published' : 'recording.unpublished', 'recording', recording.sessionId || recording.id, { topic: recording.topic });
  await saveRecordingFields(recording, { publicationStatus: publish ? 'published' : 'unpublished', status: publish ? 'published' : 'uploaded', publishedAt: publish ? now() : '' }, publish ? 'published' : 'ready_for_review');
  if (publish && recording.publicationStatus !== 'published') notifyBatchOfLecture(recording);
}

/**
 * "New lecture available" for the lecture's batch (replaces the onRecordingChanged Cloud
 * Function). Uses the course/batch saved on the lecture record, which is what students' rules check.
 */
function notifyBatchOfLecture(recording: Recording) {
  const row = Object.entries(metadataRows).find(([docId, item]) => docId === recording.id || String(item.sessionId ?? '') === recording.sessionId)?.[1] ?? {};
  const courseId = String(row.courseId ?? recording.courseId ?? '');
  const batchId = String(row.batchId ?? recording.batchId ?? '');
  if (!courseId || !batchId) return;
  const subject = String(row.subjectName ?? recording.subjectName ?? '');
  addDoc(collection(firestore, 'notifications'), {
    kind: 'published', audience: 'batch', courseId, batchId, recordingId: recording.sessionId || recording.id,
    title: 'New lecture available', message: `${subject ? `${subject}: ` : ''}${recording.topic || 'Lecture'}`.slice(0, 400),
    status: 'published', read: false, createdAt: now(), createdBy: firebaseAuth.currentUser?.uid ?? '',
  }).catch(() => undefined);
}
/** SRS 4.7 "Archived": hidden from students, kept on the video server. */
export function archiveRecording(recording: Recording) {
  logAudit('recording.archived', 'recording', recording.sessionId || recording.id, { topic: recording.topic });
  return saveRecordingFields(recording, { publicationStatus: 'unpublished', status: 'archived', publishedAt: '' }, 'archived');
}
export type RecordingEdit = Pick<Recording, 'topic' | 'chapter' | 'className' | 'classroomId' | 'classroomName' | 'recordedAt'>;
export function updateRecordingMetadata(id: string, edit: RecordingEdit) {
  const recording = mappedRecordings().find((item) => item.id === id);
  if (!recording) return Promise.reject(new Error('Recording was not found.'));
  // FR-META-006: corrections keep the original values in the audit trail.
  const before = Object.fromEntries(Object.keys(edit).map((key) => [key, recording[key as keyof RecordingEdit]]));
  logAudit('recording.metadata_corrected', 'recording', recording.sessionId || recording.id, { before, after: edit });
  return saveRecordingFields(recording, { ...edit, recordedAt: new Date(edit.recordedAt).toISOString() });
}
export async function attachUploadedVideo(recording: Recording, video: ApiVideo) {
  const url = String(video.video_url ?? video.video_path ?? '');
  if (!url) throw new Error('Video API did not return a playable video URL.');
  await saveRecordingFields(recording, {
    videoApiId: String(video.id),
    partFileIds: [url],
    storagePath: url,
    fileSizeBytes: Number(video.file_size ?? recording.fileSizeBytes) || recording.fileSizeBytes,
    mimeType: video.mime_type ?? recording.mimeType ?? 'video/mp4',
    status: 'published',
    publicationStatus: 'published',
    uploadProgress: 100,
    uploadedAt: toIso(video.created_at ?? '') || now(),
    publishedAt: now(),
    errorMessage: '',
  });
}
export function saveRecordingNotes(id: string, notes: string) {
  const recording = mappedRecordings().find((item) => item.id === id);
  return recording ? saveRecordingFields(recording, { notes }) : Promise.reject(new Error('Recording was not found.'));
}
export async function deleteRecording(recording: Recording) {
  logAudit('recording.deleted', 'recording', recording.sessionId || recording.id, { topic: recording.topic, facultyName: recording.facultyName, videoApiId: recording.videoApiId ?? '' });
  const apiVideo = apiVideos.find((video) => String(video.id) === recording.videoApiId);
  if (apiVideo?.slug) await deleteApiVideo(apiVideo.slug);
  else if (recording.videoApiId) throw new Error('Could not find this video on the video service. Refresh the Video Library and try again.');
  const match = Object.entries(metadataRows).find(([docId, row]) => docId === recording.id || String(row.videoApiId ?? '') === recording.id || String(row.sessionId ?? '') === recording.sessionId);
  if (match) await deleteDoc(doc(firestore, 'recordings', match[0]));
  await deleteDoc(doc(firestore, 'recordingEdits', recording.id));
}
export async function fetchObjectUrl(fileIds: string | string[]): Promise<string> {
  const ids = (Array.isArray(fileIds) ? fileIds : [fileIds]).filter(Boolean);
  if (!ids.length || !/^https?:\/\//i.test(ids[0])) throw new Error('This recording does not have a video API URL.');
  return ids[0];
}

export function subscribeUsers(onData: (rows: AppUser[]) => void, onError: OnError): Unsubscribe {
  return onSnapshot(collection(firestore, 'users'), (snapshot) => onData(snapshot.docs.map((item) => ({ ...item.data(), uid: item.id }) as AppUser).sort((a, b) => a.displayName.localeCompare(b.displayName))), onError);
}
export interface NewUser {
  email: string; password: string; displayName: string; role: UserRole; facultyId?: string; subject?: string;
  phone?: string; gender?: string;
  classroomId?: string; classroomName?: string; degreeId?: string; streamId?: string; year?: number; batchId?: string; batchName?: string;
}
/** First active Role Master role for faculty (same name/code test as User Manager). */
async function facultyRole() {
  const roles = await getDocs(collection(firestore, 'roles')).catch(() => null);
  const row = roles?.docs.find((item) => {
    const text = `${item.get('name') ?? ''} ${item.get('code') ?? ''}`.toLowerCase();
    return !['inactive', 'archived'].includes(String(item.get('status') ?? ''))
      && !/(webmaster|admin|mount|tripod|stud)/.test(text) && /(faculty|instructor|teacher|staff)/.test(text);
  });
  return row ? { roleId: row.id, roleName: String(row.get('name') ?? '') } : {};
}
export async function createUser(input: NewUser) {
  const secondary = initializeApp(getApp().options, `user-${crypto.randomUUID()}`);
  const auth = getAuth(secondary);
  try {
    await auth.setPersistence(inMemoryPersistence);
    const credential = await createUserWithEmailAndPassword(auth, input.email.trim().toLowerCase(), input.password);
    await updateProfile(credential.user, { displayName: input.displayName.trim() });
    const profile: AppUser = {
      uid: credential.user.uid, email: input.email.trim().toLowerCase(), displayName: input.displayName.trim(), role: input.role,
      active: true, approvalStatus: 'approved', facultyId: input.facultyId ?? '', subject: input.subject ?? '',
      phone: input.phone ?? '', gender: input.gender ?? '',
      classroomId: input.classroomId ?? '', classroomName: input.classroomName ?? '', degreeId: input.degreeId ?? '',
      streamId: input.streamId ?? '', year: input.year ?? 0, batchId: input.batchId ?? '', batchName: input.batchName ?? '', createdAt: now(),
    };
    // Faculty need a Role Master role (and Instructor ID) to connect classroom recorders.
    await setDoc(doc(firestore, 'users', credential.user.uid), { ...profile, ...(input.role === 'faculty' ? await facultyRole() : {}) });
    if (input.role === 'admin' || input.role === 'webmaster') await setDoc(doc(firestore, 'admins', credential.user.uid), { email: profile.email, role: input.role, isActive: true });
    logAudit('user.created', 'user', credential.user.uid, { email: profile.email, role: input.role });
    return { uid: credential.user.uid };
  } finally { await deleteApp(secondary); }
}
export function updateUser(uid: string, fields: Partial<Pick<AppUser, 'displayName' | 'role' | 'active' | 'facultyId' | 'subject' | 'phone' | 'gender' | 'classroomId' | 'classroomName' | 'degreeId' | 'streamId' | 'year' | 'batchId' | 'batchName'>>) {
  logAudit('user.updated', 'user', uid, { fields });
  return updateDoc(doc(firestore, 'users', uid), { ...fields, ...(fields.active !== undefined ? { approvalStatus: fields.active ? 'approved' : 'pending' } : {}) });
}
export function approveStudent(uid: string) { logAudit('user.approved', 'user', uid); return updateDoc(doc(firestore, 'users', uid), { active: true, approvalStatus: 'approved', approvedAt: now() }); }
export function deleteUserProfile(uid: string) { logAudit('user.deleted', 'user', uid); return deleteDoc(doc(firestore, 'users', uid)); }

export function subscribeMountDevices(onData: (devices: MountDevice[]) => void, onError: OnError): Unsubscribe {
  return onSnapshot(collection(firestore, 'pairings'), (snapshot) => onData(snapshot.docs.map((item) => {
    const row = item.data();
    return { mountUid: item.id, deviceName: String(row.deviceName ?? 'Mount device'), facultyUid: String(row.facultyUid ?? ''), facultyName: String(row.facultyName ?? ''), pairedAt: toIso(row.pairedAt), state: String(row.mountStatus?.state ?? 'idle'), lastSeen: Number(row.mountStatus?.lastSeen ?? 0), freeBytes: Number(row.mountStatus?.freeBytes ?? 0), sessionTopic: String(row.session?.metadata?.topic ?? '') };
  })), onError);
}

export function subscribeDeviceRegistry(onData: (devices: DeviceHealth[]) => void, onError: OnError): Unsubscribe {
  return onSnapshot(collection(firestore, 'devices'), (snapshot) => onData(snapshot.docs.map((item) => {
    const row = item.data();
    return {
      mountUid: item.id, deviceName: String(row.deviceName ?? 'Classroom phone'), accountEmail: String(row.accountEmail ?? ''),
      platform: String(row.platform ?? ''), osVersion: String(row.osVersion ?? ''), appVersion: String(row.appVersion ?? ''),
      classroomId: String(row.classroomId ?? ''), classroomName: String(row.classroomName ?? ''), state: String(row.state ?? 'idle'),
      sessionId: String(row.sessionId ?? ''), controlledBy: String(row.controlledBy ?? ''), freeBytes: Number(row.freeBytes ?? 0),
      storageStatus: row.storageStatus === 'critical' || row.storageStatus === 'low' ? row.storageStatus : 'ok',
      micPermission: ['granted', 'denied', 'undetermined'].includes(row.micPermission) ? row.micPermission : 'unknown',
      usbMic: row.usbMic === 'connected' || row.usbMic === 'missing' ? row.usbMic : 'unsupported', usbMicName: String(row.usbMicName ?? ''),
      pendingUploads: Number(row.pendingUploads ?? 0), failedUploads: Number(row.failedUploads ?? 0),
      lastError: String(row.lastError ?? ''), lastErrorAt: toIso(row.lastErrorAt), bootedAt: toIso(row.bootedAt), lastHeartbeat: Number(row.lastHeartbeat ?? 0), wakeRequestedAt: Number(row.wakeRequestedAt ?? 0), wakeAckFor: Number(row.wakeAckFor ?? 0), offlineNotifiedAt: String(row.offlineNotifiedAt ?? ''),
    } satisfies DeviceHealth;
  }).sort((a, b) => a.deviceName.localeCompare(b.deviceName))), onError);
}

/** FR-DEV-007 state of a classroom phone from its latest heartbeat. */
export function deviceCondition(device: DeviceHealth, now: number, offlineMinutes: number, requireUsbMic = false): DeviceCondition {
  if (!device.lastHeartbeat || now - device.lastHeartbeat > offlineMinutes * 60_000) return 'Offline';
  if (device.state === 'recording' || device.state === 'paused') return 'Recording';
  if (device.state === 'uploading' || device.state === 'saving') return 'Uploading';
  if (device.micPermission === 'denied' || (requireUsbMic && device.usbMic === 'missing')) return 'Microphone Error';
  if (device.storageStatus !== 'ok') return 'Storage Warning';
  if (device.failedUploads > 0 || (device.lastErrorAt && now - Date.parse(device.lastErrorAt) < 60 * 60_000)) return 'Fault';
  return 'Online';
}

function subscribeCatalog<T extends { id: string }>(name: string, onData: (rows: T[]) => void, onError: OnError, sort?: (a: T, b: T) => number): Unsubscribe {
  return onSnapshot(collection(firestore, name), (snapshot) => { const rows = snapshot.docs.map((item) => ({ ...item.data(), id: item.id }) as T); onData(sort ? rows.sort(sort) : rows); }, onError);
}
function saveItem<T extends { id: string }>(name: string, item: Omit<T, 'id'>, id?: string) {
  const row = id ? doc(firestore, name, id) : doc(collection(firestore, name));
  return setDoc(row, item, { merge: true });
}
function deleteItem(name: string, id: string) { return deleteDoc(doc(firestore, name, id)); }

export const subscribeBatches = (onData: (rows: Batch[]) => void, onError: OnError) => subscribeCatalog<Batch>('batches', onData, onError, byName);
export const subscribeClassrooms = (onData: (rows: Classroom[]) => void, onError: OnError) => subscribeCatalog<Classroom>('classrooms', onData, onError, (a, b) => a.roomNo.localeCompare(b.roomNo, undefined, { numeric: true }));
export const subscribeDegrees = (onData: (rows: Degree[]) => void, onError: OnError) => subscribeCatalog<Degree>('degrees', onData, onError, byName);
export const subscribeStreams = (onData: (rows: Stream[]) => void, onError: OnError) => subscribeCatalog<Stream>('streams', onData, onError, byName);
export const subscribeSubjects = (onData: (rows: Subject[]) => void, onError: OnError) => subscribeCatalog<Subject>('subjects', onData, onError, byName);

export function subscribeChapters(onData: (chapters: Map<string, Chapter[]>) => void, onError: OnError): Unsubscribe {
  return onSnapshot(collection(firestore, 'chapters'), (snapshot) => {
    const grouped = new Map<string, Chapter[]>();
    for (const chapter of snapshot.docs.map((item) => ({ ...item.data(), id: item.id }) as Chapter)) grouped.set(chapter.subjectId, [...(grouped.get(chapter.subjectId) ?? []), chapter]);
    for (const list of grouped.values()) list.sort(byName);
    onData(grouped);
  }, onError);
}
export const saveBatch = (item: Omit<Batch, 'id'>, id?: string) => saveItem<Batch>('batches', item, id);
export const deleteBatch = (id: string) => deleteItem('batches', id);
export const saveClassroom = (item: Omit<Classroom, 'id'>, id?: string) => saveItem<Classroom>('classrooms', { ...item, roomNo: item.roomNo.trim(), capacity: Number(item.capacity) || 0 }, id);
export const deleteClassroom = (id: string) => deleteItem('classrooms', id);
export const saveDegree = (item: Omit<Degree, 'id'>, id?: string) => saveItem<Degree>('degrees', { ...item, name: item.name.trim(), durationYears: Math.min(6, Math.max(1, Math.round(item.durationYears))) }, id);
export const deleteDegree = (id: string) => deleteItem('degrees', id);
export const saveStream = (item: Omit<Stream, 'id'>, id?: string) => saveItem<Stream>('streams', { ...item, name: item.name.trim(), code: item.code.trim().toUpperCase() }, id);
export const deleteStream = (id: string) => deleteItem('streams', id);
export function saveSubject(item: Omit<Subject, 'id' | 'legacyClassName' | 'chapters'>, id?: string) { return saveItem<Subject>('subjects', { ...item, name: item.name.trim(), code: item.code.trim().toUpperCase(), chapters: [], legacyClassName: '' }, id); }
export const deleteSubject = (id: string) => deleteItem('subjects', id);

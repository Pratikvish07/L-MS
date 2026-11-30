import { arrayUnion, collection, deleteDoc, doc, getDoc, onSnapshot, query, serverTimestamp, setDoc, updateDoc, where, writeBatch } from 'firebase/firestore';
import { Platform } from 'react-native';
import type { AppUser } from '@/types/auth.types';
import type { LectureMetadata, Recording, RecordingStatus } from '@/types/recording.types';
import { toIso } from '@/utils/date';
import { createSessionId } from '@/utils/id';
import { firebaseAuth, firestore } from './firebase';
import { getLmsSettings } from './settings.service';

type Row = Record<string, any>;
const now = () => new Date().toISOString();

export function mapRecording(data: Row): Recording {
  const id = String(data.id ?? data.sessionId ?? '');
  return {
    id,
    sessionId: String(data.sessionId ?? id),
    facultyUid: String(data.facultyUid ?? ''),
    mountUid: String(data.mountUid ?? ''),
    classroomId: String(data.classroomId ?? ''),
    classroomName: String(data.classroomName ?? data.classroomId ?? ''),
    facultyId: String(data.facultyId ?? ''),
    facultyName: String(data.facultyName ?? ''),
    degreeId: String(data.degreeId ?? ''),
    degreeName: String(data.degreeName ?? ''),
    streamId: String(data.streamId ?? ''),
    streamName: String(data.streamName ?? ''),
    year: Number(data.year ?? 0),
    batchId: String(data.batchId ?? ''),
    batchName: String(data.batchName ?? ''),
    subjectId: String(data.subjectId ?? ''),
    subjectName: String(data.subjectName ?? ''),
    courseId: String(data.courseId ?? data.subjectId ?? ''),
    courseName: String(data.courseName ?? data.subjectName ?? ''),
    className: String(data.className ?? ''),
    chapter: String(data.chapter ?? ''),
    topic: String(data.topic ?? ''),
    lectureNumber: String(data.lectureNumber ?? ''),
    recordedAt: toIso(data.recordedAt),
    durationSeconds: Number(data.durationSeconds ?? 0),
    fileSizeBytes: Number(data.fileSizeBytes ?? 0),
    partFileIds: Array.isArray(data.partFileIds) ? data.partFileIds.map(String) : [],
    videoApiId: String(data.videoApiId ?? ''),
    thumbnailFileId: String(data.thumbnailFileId ?? ''),
    mimeType: String(data.mimeType ?? ''),
    status: (data.status ?? 'ready') as RecordingStatus,
    publicationStatus: data.publicationStatus === 'published' ? 'published' : 'unpublished',
    uploadProgress: Number(data.uploadProgress ?? 0),
    errorMessage: String(data.errorMessage ?? ''),
    notes: String(data.notes ?? ''),
    startedAt: toIso(data.startedAt),
    endedAt: toIso(data.endedAt),
    uploadedAt: toIso(data.uploadedAt),
    createdAt: toIso(data.createdAt),
    updatedAt: toIso(data.updatedAt),
  };
}

export async function createRecordingSession(faculty: AppUser, mountUid: string, lecture: Omit<LectureMetadata, 'facultyId' | 'facultyName'>) {
  const sessionId = createSessionId();
  const metadata: LectureMetadata = { ...lecture, facultyId: faculty.facultyId || faculty.uid, facultyName: faculty.displayName };
  await setDoc(doc(firestore, 'recordings', sessionId), {
    ...metadata, courseId: metadata.courseId || metadata.subjectId, courseName: metadata.courseName || metadata.subjectName, sessionId, facultyUid: faculty.uid, mountUid,
    status: 'ready', publicationStatus: 'unpublished', uploadProgress: 0,
    durationSeconds: 0, fileSizeBytes: 0, partFileIds: [], createdAt: now(), updatedAt: now(),
    statusHistory: [{ event: 'scheduled', at: now() }],
  });
  return { sessionId, metadata };
}

export function discardReadySession(sessionId: string) { return deleteDoc(doc(firestore, 'recordings', sessionId)); }

export function subscribeToFacultyRecordings(facultyUid: string, onData: (recordings: Recording[]) => void, onError: (error: Error) => void) {
  return onSnapshot(query(collection(firestore, 'recordings'), where('facultyUid', '==', facultyUid)), (snapshot) => {
    onData(snapshot.docs.map((item) => mapRecording({ ...item.data(), id: item.id })).sort((a, b) => b.recordedAt.localeCompare(a.recordedAt)));
  }, onError);
}

/** Published lectures of the student's course + batch (the same check the Firestore rules make). */
export function subscribeToClassRecordings(courseId: string, batchId: string, onData: (recordings: Recording[]) => void, onError: (error: Error) => void) {
  const recordingsQuery = query(collection(firestore, 'recordings'), where('publicationStatus', '==', 'published'), where('courseId', '==', courseId), where('batchId', '==', batchId));
  return onSnapshot(recordingsQuery, (snapshot) => onData(snapshot.docs.map((item) => mapRecording({ ...item.data(), id: item.id })).sort((a, b) => b.recordedAt.localeCompare(a.recordedAt))), onError);
}

export function subscribeToRecording(sessionId: string, onData: (recording: Recording | null) => void, onError: (error: Error) => void) {
  return onSnapshot(doc(firestore, 'recordings', sessionId), (snapshot) => onData(snapshot.exists() ? mapRecording({ ...snapshot.data(), id: snapshot.id }) : null), onError);
}

/**
 * SRS 4.7 lifecycle events. Each is stored with its time in recordings/{id}.statusHistory,
 * next to the coarse `status` field the apps filter on.
 */
export type LifecycleEvent =
  | 'scheduled' | 'start_requested' | 'device_initializing' | 'recording' | 'stop_requested' | 'finalizing'
  | 'upload_pending' | 'uploading' | 'processing' | 'ready_for_review' | 'published' | 'failed' | 'start_rejected' | 'upload_retry_requested';

/** Kinds the Firestore rules accept for app-written notifications (see appNotification()). */
type NotificationKind = 'uploaded' | 'ready_for_review' | 'failed' | 'published';
interface LectureNotification {
  kind: NotificationKind;
  audience: 'user' | 'admins' | 'batch';
  title: string;
  message: string;
}

function recordingPatch(data: Record<string, unknown>, event?: LifecycleEvent, detail?: string) {
  const history = event ? { statusHistory: arrayUnion({ event, at: now(), ...(detail ? { detail: detail.slice(0, 200) } : {}) }) } : {};
  return { ...data, ...history, updatedAt: now() };
}

/**
 * Lecture change + its audit entry + notifications in ONE batched write (replaces the
 * onRecordingChanged Cloud Function). The rules check each notification against the lecture as
 * it is after this write. If the batch is refused, the lecture change is still saved on its own,
 * so a notification problem can never lose an upload result.
 */
async function updateRecording(
  sessionId: string, data: Record<string, unknown>, event?: LifecycleEvent, detail?: string,
  notifications: (lecture: Row) => LectureNotification[] = () => [],
) {
  const ref = doc(firestore, 'recordings', sessionId);
  const patch = recordingPatch(data, event, detail);
  const actor = firebaseAuth.currentUser;
  const statusChange = typeof data.status === 'string';
  if (!actor || !statusChange) return updateDoc(ref, patch);

  const before = await getDoc(ref).catch(() => null);
  const lecture: Row = before?.exists() ? before.data() : {};
  const previousStatus = String(lecture.status ?? '');
  const batch = writeBatch(firestore);
  batch.update(ref, patch);
  if (previousStatus !== data.status) {
    batch.set(doc(collection(firestore, 'auditLogs')), {
      actorUid: actor.uid, actorEmail: actor.email ?? '', source: `mobile-${Platform.OS}`, action: 'recording.status_changed',
      entityType: 'recording', entityId: sessionId, result: data.status === 'failed' ? 'error' : 'ok',
      meta: { from: previousStatus || null, to: data.status, ...(data.errorMessage ? { error: String(data.errorMessage).slice(0, 200) } : {}) },
      at: serverTimestamp(),
    });
    const after = { ...lecture, ...data };
    for (const note of notifications(after)) {
      batch.set(doc(collection(firestore, 'notifications')), {
        kind: note.kind, audience: note.audience, title: note.title.slice(0, 80), message: note.message.slice(0, 400),
        recordingId: sessionId, status: 'published', read: false, createdAt: now(), createdBy: actor.uid,
        ...(note.audience === 'user' ? { userUid: String(after.facultyUid ?? '') } : {}),
        ...(note.audience === 'batch' ? { courseId: String(after.courseId ?? ''), batchId: String(after.batchId ?? '') } : {}),
      });
    }
  }
  try {
    await batch.commit();
  } catch (error) {
    // Notification/audit refused (e.g. rules not deployed yet): keep the lecture change itself.
    if ((error as { code?: string }).code !== 'permission-denied') throw error;
    await updateDoc(ref, patch);
  }
}

const topicOf = (lecture: Row) => String(lecture.topic || 'Lecture');

/** Adds a lifecycle event without changing the status (e.g. the faculty's start/stop request). */
export const logRecordingEvent = (sessionId: string, event: LifecycleEvent, detail?: string) => updateRecording(sessionId, {}, event, detail);

export const markRecordingStarted = (sessionId: string, detail?: string) => updateRecording(sessionId, { status: 'recording', startedAt: now(), errorMessage: null }, 'recording', detail);
export const markRecordingAborted = (sessionId: string, errorMessage: string) => updateRecording(sessionId, { status: 'ready', errorMessage: errorMessage.slice(0, 500) }, 'start_rejected', errorMessage);
export const markSavedLocally = (sessionId: string, durationSeconds: number, fileSizeBytes: number) => updateRecording(sessionId, { status: 'saved_locally', durationSeconds: Math.round(durationSeconds), fileSizeBytes, endedAt: now(), uploadProgress: 0 }, 'upload_pending');
export const markUploading = (sessionId: string) => updateRecording(sessionId, { status: 'uploading', uploadProgress: 0, errorMessage: null }, 'uploading');
export const setUploadProgress = (sessionId: string, uploadProgress: number) => updateRecording(sessionId, { uploadProgress });

/**
 * The video server has the file. Whether students see it now depends on the admin's
 * publication policy (settings/lms.autoPublish); otherwise it waits as "Ready for review".
 */
export async function markUploaded(sessionId: string, fields: { partFileIds: string[]; thumbnailFileId: string; fileSizeBytes: number; mimeType: string; videoApiId?: string }) {
  const { autoPublish } = await getLmsSettings();
  return updateRecording(sessionId, {
    partFileIds: fields.partFileIds, ...(fields.videoApiId ? { videoApiId: fields.videoApiId } : {}), thumbnailFileId: fields.thumbnailFileId || '',
    fileSizeBytes: fields.fileSizeBytes, mimeType: fields.mimeType, status: 'uploaded', uploadProgress: 100, uploadedAt: now(), errorMessage: null,
    ...(autoPublish ? { publicationStatus: 'published', publishedAt: now() } : { publicationStatus: 'unpublished' }),
  }, autoPublish ? 'published' : 'ready_for_review', undefined, (lecture) => {
    const topic = topicOf(lecture);
    const notes: LectureNotification[] = [{
      kind: 'uploaded', audience: 'user', title: 'Lecture uploaded',
      message: `“${topic}” was uploaded${autoPublish ? ' and published to students' : ' and is waiting for review'}.`,
    }];
    if (autoPublish) {
      if (lecture.courseId && lecture.batchId) notes.push({ kind: 'published', audience: 'batch', title: 'New lecture available', message: `${lecture.subjectName ? `${lecture.subjectName}: ` : ''}${topic}` });
    } else {
      notes.push({ kind: 'ready_for_review', audience: 'admins', title: 'Lecture ready for review', message: `“${topic}” by ${lecture.facultyName || 'faculty'} is waiting to be published.` });
    }
    return notes;
  });
}
export const markPending = (sessionId: string) => updateRecording(sessionId, { status: 'saved_locally', uploadProgress: 0 }, 'upload_pending');
export const markFailed = (sessionId: string, errorMessage: string) => updateRecording(sessionId, { status: 'failed', errorMessage: errorMessage.slice(0, 500) }, 'failed', errorMessage, (lecture) => {
  const message = `“${topicOf(lecture)}” could not upload: ${errorMessage.slice(0, 200)}. The file is still on the classroom phone and will be retried.`;
  return [
    { kind: 'failed', audience: 'user', title: 'Upload failed', message },
    { kind: 'failed', audience: 'admins', title: 'Upload failed', message },
  ];
});

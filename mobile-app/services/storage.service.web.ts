import type { LocalRecording } from '@/types/recording.types';
import { getVideoBlob, listLocalRecordings, updateLocalRecording } from './local-recordings.service.web';
import { markFailed, markPending, markUploaded, markUploading, setUploadProgress } from './recording.service';
import { cancelVideoUpload, getVideosFromApi, uploadVideoToApi, VideoUploadCancelledError, type ApiVideo } from './video-upload.service';

function videoTitle(entry: LocalRecording) {
  const topic = entry.metadata.topic.trim() || 'Lecture video';
  return `${topic} - ${entry.sessionId}`;
}

/** Browser pipeline: the video stays in IndexedDB until the video API upload succeeds. */
export type UploadStep = 'compressing' | 'uploading' | 'saving' | 'finalizing' | 'done';
export interface UploadCallbacks {
  onProgress?: (fraction: number, bytesTransferred: number, totalBytes: number) => void;
  onStep?: (step: UploadStep) => void;
  onCompressProgress?: (fraction: number) => void;
}

let cancelled = false;
export function cancelActiveUpload() { cancelled = true; cancelVideoUpload(); }
export function describeUploadError(error: unknown) { return error instanceof Error ? error.message : String(error); }

// Lectures uploading right now: a second start for the same lecture is refused (no duplicates).
const inFlight = new Set<string>();

/** Resume uploads still waiting in IndexedDB after a reload, foregrounding, or a network outage. */
export async function retryPendingUploads() {
  const entries = await listLocalRecordings();
  for (const entry of entries) {
    if (entry.uploaded || inFlight.has(entry.sessionId)) continue;
    const blob = await getVideoBlob(entry.sessionId).catch(() => undefined);
    if (!blob || blob.size <= 0) continue;
    void uploadRecording(entry).catch(() => undefined);
  }
}

/** The video server already has this lecture (an earlier upload finished but its Firestore save was lost). */
async function findUploadedCopy(sessionId: string) {
  const videos = await getVideosFromApi().catch(() => [] as ApiVideo[]);
  return videos.find((video) => String(video.title ?? '').endsWith(` - ${sessionId}`) && (video.video_url || video.video_path));
}

export async function uploadRecording(entry: LocalRecording, callbacks: UploadCallbacks = {}) {
  const { sessionId } = entry;
  if (inFlight.has(sessionId)) throw new Error('This lecture is already uploading.');
  inFlight.add(sessionId);
  cancelled = false;
  try {
    const existing = await findUploadedCopy(sessionId);
    if (existing) {
      // Do not upload a duplicate: just record the copy that is already on the server.
      await markUploaded(sessionId, { partFileIds: [String(existing.video_url ?? existing.video_path)], videoApiId: String(existing.id), thumbnailFileId: '', fileSizeBytes: Number(existing.file_size ?? 0) || entry.fileSizeBytes, mimeType: existing.mime_type ?? 'video/mp4' });
      await updateLocalRecording(sessionId, { uploaded: true, lastError: undefined });
      callbacks.onStep?.('done');
      return;
    }
    const video = await getVideoBlob(sessionId);
    if (!video) throw new Error('The recording is no longer stored in this browser.');
    await markUploading(sessionId).catch(() => undefined);
    callbacks.onStep?.('uploading');
    const extension = video.type === 'video/mp4' ? 'mp4' : 'webm';
    const mimeType = video.type || entry.mimeType || 'video/webm';
    let lastProgressWriteAt = 0;
    let lastProgressPercent = -1;
    const uploadResult = await uploadVideoToApi(
      videoTitle(entry),
      video,
      `${sessionId}.${extension}`,
      mimeType,
      { onProgress: (fraction, transferred, size) => {
        callbacks.onProgress?.(fraction, transferred, size);
        const percent = Math.floor(fraction * 100);
        const now = Date.now();
        if (percent !== lastProgressPercent && (now - lastProgressWriteAt >= 5_000 || percent === 100)) {
          lastProgressWriteAt = now;
          lastProgressPercent = percent;
          setUploadProgress(sessionId, percent).catch(() => undefined);
        }
      } },
    );
    if (cancelled) throw new UploadCancelledError();
    callbacks.onStep?.('saving');
    await markUploaded(sessionId, { partFileIds: [uploadResult.path], videoApiId: uploadResult.id, thumbnailFileId: '', fileSizeBytes: uploadResult.size || video.size, mimeType: uploadResult.mimeType }).catch(() => undefined);
    callbacks.onStep?.('finalizing');
    await updateLocalRecording(sessionId, { uploaded: true, lastError: undefined });
    callbacks.onStep?.('done');
  } catch (error) {
    if (cancelled || error instanceof UploadCancelledError || error instanceof VideoUploadCancelledError) {
      await markPending(sessionId).catch(() => undefined);
      throw new UploadCancelledError();
    }
    const message = describeUploadError(error);
    await updateLocalRecording(sessionId, { lastError: message }).catch(() => undefined);
    await markFailed(sessionId, message).catch(() => undefined);
    throw new Error(message);
  } finally {
    inFlight.delete(sessionId);
  }
}

export class UploadCancelledError extends Error {
  constructor() { super('Upload cancelled. The recording is still saved in this browser.'); }
}

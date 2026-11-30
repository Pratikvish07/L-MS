import { File, Paths } from 'expo-file-system';
import type { LocalRecording } from '@/types/recording.types';

const recordings = new Map<string, LocalRecording>();
let loaded = false;
const indexFile = new File(Paths.document, 'lecture-recordings.json');

async function ensureLoaded() {
  if (loaded) return;
  loaded = true;
  try {
    if (!indexFile.exists) return;
    const rows = await indexFile.json();
    if (Array.isArray(rows)) for (const row of rows) recordings.set(String(row.sessionId), row as LocalRecording);
  } catch { /* A corrupt queue index must not prevent a new recording. */ }
}

async function saveIndex() {
  indexFile.write(JSON.stringify([...recordings.values()]));
}

export async function listLocalRecordings(): Promise<LocalRecording[]> {
  await ensureLoaded();
  return [...recordings.values()];
}

export async function getLocalRecording(sessionId: string) {
  await ensureLoaded();
  return recordings.get(sessionId);
}

export async function persistRecording(
  cacheUri: string,
  entry: Omit<LocalRecording, 'videoUri' | 'fileSizeBytes' | 'savedAt'>,
): Promise<LocalRecording> {
  await ensureLoaded();
  const file = new File(cacheUri);
  if (!file.exists) throw new Error('The camera recording file is missing.');
  const durable = new File(Paths.document, `lecture-${entry.sessionId}.mp4`);
  if (durable.uri !== file.uri) {
    if (durable.exists) durable.delete();
    file.copy(durable);
  }
  const saved: LocalRecording = {
    ...entry,
    videoUri: durable.uri,
    fileSizeBytes: durable.size ?? file.size ?? 0,
    savedAt: new Date().toISOString(),
  };
  recordings.set(entry.sessionId, saved);
  await saveIndex();
  return saved;
}

export async function persistThumbnail(cacheUri: string, _sessionId: string): Promise<string> {
  return cacheUri;
}

export async function updateLocalRecording(sessionId: string, patch: Partial<LocalRecording>) {
  await ensureLoaded();
  const entry = recordings.get(sessionId);
  if (entry) { recordings.set(sessionId, { ...entry, ...patch }); await saveIndex(); }
}

export async function persistCompressedVideo(_sessionId: string, compressedUri: string) {
  const file = new File(compressedUri);
  if (!file.exists) throw new Error('The compressed recording file is missing.');
  return { uri: compressedUri, size: file.size ?? 0 };
}

export async function removeLocalRecording(sessionId: string) {
  await ensureLoaded();
  const entry = recordings.get(sessionId);
  if (!entry) return;
  for (const uri of [entry.videoUri, entry.compressedUri, entry.thumbnailUri]) {
    if (!uri) continue;
    const file = new File(uri);
    if (file.exists) file.delete();
  }
  recordings.delete(sessionId);
  await saveIndex();
}

export async function getPlayableUri(entry: LocalRecording): Promise<string> {
  return entry.compressedUri ?? entry.videoUri;
}

export async function cleanupUploadedRecordings() {
  for (const entry of recordings.values()) {
    if (entry.uploaded) await removeLocalRecording(entry.sessionId);
  }
}

export function availableBytes(): number {
  try { return Paths.availableDiskSpace; } catch { return 0; }
}

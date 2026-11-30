import { arrayUnion, doc, onSnapshot, setDoc } from 'firebase/firestore';

import { firestore } from './firebase';

const baseUrl = (import.meta.env.VITE_VIDEO_API_BASE_URL || 'https://nvqf.vocmanindia.com').replace(/\/+$/, '');

export interface ApiVideo {
  id: string | number;
  title: string;
  slug?: string;
  file_name?: string;
  video_path?: string;
  video_url: string;
  file_size?: string | number;
  duration?: number | string | null;
  mime_type?: string;
  created_at?: string;
  updated_at?: string;
  thumbnail_url?: string | null;
}

/*
 * The video server has no working delete, so "removing" a video hides it in this admin:
 * the IDs are kept in Firestore (recordingEdits/_hiddenVideos, admin-only) and filtered out
 * of every list here. The file stays on the video server.
 */
const hiddenRef = doc(firestore, 'recordingEdits', '_hiddenVideos');
let hiddenIds = new Set<string>();
let hiddenReady: Promise<void> | null = null;
function watchHidden() {
  if (!hiddenReady) {
    hiddenReady = new Promise<void>((resolve) => {
      onSnapshot(hiddenRef, (snapshot) => {
        hiddenIds = new Set(((snapshot.data()?.ids ?? []) as unknown[]).map(String));
        resolve();
      }, () => resolve());
    });
  }
  return hiddenReady;
}

/** Hide a video from the admin (and from lecture matching). */
export async function hideApiVideo(id: string | number) {
  await setDoc(hiddenRef, { ids: arrayUnion(String(id)) }, { merge: true });
  hiddenIds.add(String(id));
}

/** Delete on the video server if it supports it; otherwise hide it here. */
export async function removeApiVideo(video: ApiVideo): Promise<'deleted' | 'hidden'> {
  try {
    if (video.slug) { await deleteApiVideo(video.slug); return 'deleted'; }
  } catch { /* the server has no working delete: fall back to hiding */ }
  await hideApiVideo(video.id);
  return 'hidden';
}

export async function getApiVideos(): Promise<ApiVideo[]> {
  await watchHidden();
  const url = import.meta.env.DEV ? '/api/videos' : `${baseUrl}/api/videos`;
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.status === false) {
    throw new Error(payload?.message ?? payload?.error ?? `Video API request failed (${response.status}).`);
  }
  const videos = Array.isArray(payload) ? payload : payload?.data;
  if (!Array.isArray(videos)) throw new Error('Video API response did not include a video list.');
  return videos.filter((video: ApiVideo) => typeof video.video_url === 'string' && video.video_url && !hiddenIds.has(String(video.id)));
}

export async function uploadApiVideo(title: string, file: File): Promise<ApiVideo> {
  if (file.size > 100 * 1024 * 1024) throw new Error('Video exceeds the 100 MB upload limit.');
  const form = new FormData();
  form.append('title', title);
  form.append('video', file);
  const endpoint = import.meta.env.DEV ? '/api/videos/video' : `${baseUrl}/api/videos/video`;
  let response = await fetch(endpoint, { method: 'POST', body: form, headers: { Accept: 'application/json' } });
  // Keep compatibility with deployments that expose the older collection route.
  if (response.status === 404) {
    const fallback = new FormData();
    fallback.append('title', title);
    fallback.append('video', file);
    response = await fetch(import.meta.env.DEV ? '/api/videos' : `${baseUrl}/api/videos`, { method: 'POST', body: fallback, headers: { Accept: 'application/json' } });
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.status === false) throw new Error(payload?.message ?? payload?.error ?? `Video upload failed (${response.status}).`);
  const video = payload?.data ?? payload?.video ?? payload;
  if (!video || (video.id == null && !video.video_url && !video.video_path)) throw new Error('Video API response did not include the uploaded video.');
  return video as ApiVideo;
}

/**
 * The video service identifies a single video by its SLUG (e.g. "NVQF-17269467"), not its numeric id:
 *   GET | POST | DELETE  /api/videos/{slug}
 * (Requests by numeric id answer "Video not found.")
 */
const apiPrefix = import.meta.env.DEV ? '' : baseUrl;
const videoUrl = (slug: string) => `${apiPrefix}/api/videos/${encodeURIComponent(slug)}`;
const videoActionUrl = (slug: string) => `${apiPrefix}/api/videos/video/${encodeURIComponent(slug)}`;

/** Replaces a video's title and file. POST (not PUT) so the multipart body reaches the server. */
export async function updateApiVideo(slug: string, title: string, file: File): Promise<void> {
  if (!slug) throw new Error('This video has no slug, so the video service cannot find it.');
  if (file.size > 100 * 1024 * 1024) throw new Error('Video exceeds the 100 MB upload limit.');
  const form = new FormData();
  form.append('title', title);
  form.append('video', file);
  const response = await fetch(videoUrl(slug), { method: 'POST', body: form, headers: { Accept: 'application/json' } });
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.status === false) throw new Error(payload?.message ?? payload?.error ?? `Video update failed (${response.status}).`);
}

export async function deleteApiVideo(slug: string): Promise<void> {
  if (!slug) throw new Error('This video has no slug, so the video service cannot find it.');
  // New API route: DELETE /api/videos/video/{slug}. Keep the older route as a
  // compatibility fallback for existing deployments.
  let response = await fetch(videoActionUrl(slug), { method: 'DELETE', headers: { Accept: 'application/json' } });
  if (response.status === 404) {
    response = await fetch(videoUrl(slug), { method: 'DELETE', headers: { Accept: 'application/json' } });
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.status === false) throw new Error(payload?.message ?? payload?.error ?? `Video delete failed (${response.status}).`);
}

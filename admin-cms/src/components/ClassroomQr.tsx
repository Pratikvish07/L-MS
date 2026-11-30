import { doc, getDoc, onSnapshot, setDoc } from 'firebase/firestore';
import { useEffect, useMemo, useState } from 'react';
import { toQR } from 'toqr';

import { useAuth } from '../auth/AuthProvider';
import { logAudit } from '../lib/audit';
import { firestore } from '../lib/firebase';
import { Modal } from './Modal';

/** Same format the faculty app parses (mobile-app/services/pairing.service.ts → parseClassroomQr). */
export const classroomQrPayload = (classroomId: string, key: string) => `finetuition://classroom?c=${classroomId}&k=${key}`;

function newKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function qrSvg(value: string, size: number) {
  const modules = toQR(value);
  const side = Math.sqrt(modules.length);
  const quiet = 4;
  const total = side + quiet * 2;
  let path = '';
  modules.forEach((on, i) => { if (on) path += `M${(i % side) + quiet} ${Math.floor(i / side) + quiet}h1v1h-1z`; });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`;
}

/** Creates the classroom's QR key if it has none yet (called when a mount user is saved). */
export async function ensureClassroomKey(classroomId: string, by: string) {
  const ref = doc(firestore, 'classroomKeys', classroomId);
  if ((await getDoc(ref)).exists()) return false;
  await setDoc(ref, { key: newKey(), rotatedAt: new Date().toISOString(), rotatedBy: by });
  logAudit('classroom.qr_created', 'classroom', classroomId, {});
  return true;
}

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** PNG of the printable card (room name + QR + mount login), for WhatsApp/print shops. */
async function cardPng(roomNo: string, mountLabel: string, payload: string) {
  const width = 900, height = 1150;
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrSvg(payload, 640))}`;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot draw images.');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = '#111'; ctx.lineWidth = 6; ctx.strokeRect(20, 20, width - 40, height - 40);
  ctx.fillStyle = '#111'; ctx.textAlign = 'center';
  ctx.font = 'bold 60px system-ui, sans-serif'; ctx.fillText(`Classroom ${roomNo}`, width / 2, 110);
  ctx.font = 'bold 34px system-ui, sans-serif'; ctx.fillText('Connect the lecture recorder', width / 2, 165);
  ctx.drawImage(img, (width - 640) / 2, 200, 640, 640);
  ctx.font = '30px system-ui, sans-serif'; ctx.fillText('Faculty app → Connect recorder → Scan classroom QR', width / 2, 900);
  if (mountLabel) { ctx.font = '26px system-ui, sans-serif'; ctx.fillStyle = '#444'; ctx.fillText(`Recorder: ${mountLabel}`, width / 2, 950); }
  ctx.font = '24px system-ui, sans-serif'; ctx.fillStyle = '#666'; ctx.fillText('Registered faculty only. Do not share a photo of this code.', width / 2, 1060);
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Could not create the image.'))), 'image/png'));
}

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);

/**
 * Printed "connect recorder" QR for one classroom. Stick it at hand height in the room: faculty scan
 * it instead of the classroom phone, which may be mounted out of reach. Only registered faculty
 * (Role Master role + Instructor ID) can connect with it; the Firestore rules check the key.
 */
export function ClassroomQrModal({ classroomId, roomNo, mountId, mountName, mountEmail = '', intro, onClose }: {
  classroomId: string; roomNo: string; mountId: string; mountName: string; mountEmail?: string; intro?: string; onClose: () => void;
}) {
  const mountLabel = [mountName, mountEmail].filter(Boolean).join(' · ');
  const { user } = useAuth();
  const [key, setKey] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => onSnapshot(doc(firestore, 'classroomKeys', classroomId), (snap) => setKey(snap.exists() ? String(snap.get('key') ?? '') || null : null), (cause) => setError(cause.message)), [classroomId]);
  const svg = useMemo(() => (key ? qrSvg(classroomQrPayload(classroomId, key), 260) : ''), [classroomId, key]);

  const rotate = async (replacing: boolean) => {
    if (replacing && !window.confirm(`Replace the QR for ${roomNo}? The printed QR in the room stops working immediately; print and stick up the new one.`)) return;
    setBusy(true); setError('');
    try {
      await setDoc(doc(firestore, 'classroomKeys', classroomId), { key: newKey(), rotatedAt: new Date().toISOString(), rotatedBy: user?.uid ?? '' });
      logAudit(replacing ? 'classroom.qr_replaced' : 'classroom.qr_created', 'classroom', classroomId, { roomNo });
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not save the QR key.'); } finally { setBusy(false); }
  };

  const print = () => {
    const win = window.open('', '_blank', 'width=600,height=800');
    if (!win || !key) return;
    win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Classroom ${escape(roomNo)} recorder QR</title>
<style>body{font-family:system-ui,sans-serif;text-align:center;padding:32px;color:#111}h1{font-size:30px;margin:0 0 4px}p{margin:6px 0;font-size:15px}.box{display:inline-block;border:3px solid #111;border-radius:16px;padding:24px 28px}small{color:#555}</style>
</head><body><div class="box"><h1>Classroom ${escape(roomNo)}</h1><p><strong>Connect the lecture recorder</strong></p>${qrSvg(classroomQrPayload(classroomId, key), 320)}
<p>Faculty app → <strong>Connect recorder</strong> → <strong>Scan classroom QR</strong></p>${mountLabel ? `<p><small>Recorder: ${escape(mountLabel)}</small></p>` : ''}<small>Registered faculty only. Do not share a photo of this code.</small></div>
<script>window.onload=()=>{window.print();}</script></body></html>`);
    win.document.close();
  };

  return (
    <Modal title={`Recorder QR · ${roomNo}`} onClose={onClose} footer={<>
      <button className="btn btn-outline" onClick={onClose}>Close</button>
      {key && <button className="btn btn-soft-danger" disabled={busy} onClick={() => void rotate(true)}>Replace QR</button>}
      {key && <button className="btn btn-outline" onClick={() => download(`classroom-${roomNo}-recorder-qr.svg`, new Blob([qrSvg(classroomQrPayload(classroomId, key), 1024)], { type: 'image/svg+xml' }))}>Download SVG</button>}
      {key && <button className="btn btn-outline" disabled={busy} onClick={() => { setError(''); cardPng(roomNo, mountLabel, classroomQrPayload(classroomId, key)).then((blob) => download(`classroom-${roomNo}-recorder-qr.png`, blob)).catch((cause) => setError(cause instanceof Error ? cause.message : 'Could not create the image.')); }}>Download PNG</button>}
      {key ? <button className="btn" onClick={print}>Print</button> : <button className="btn" disabled={busy || key === undefined} onClick={() => void rotate(false)}>{busy ? 'Creating…' : 'Create QR'}</button>}
    </>}>
      {intro && <div className="notice" role="status">{intro}</div>}
      {error && <div className="alert" role="alert">{error}</div>}
      {!mountId && <div className="alert">No mount phone is set for this classroom. Edit the classroom and choose its mount phone, otherwise the QR has nothing to connect to.</div>}
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
        {key === undefined ? <span className="cell-sub">Loading…</span>
          : key ? <div dangerouslySetInnerHTML={{ __html: svg }} />
          : <span className="cell-sub">This classroom has no recorder QR yet.</span>}
        <p className="cell-sub" style={{ textAlign: 'center', maxWidth: 420 }}>
          Print this and stick it at hand height in the room (desk, whiteboard edge or door). Faculty scan it to take control of {mountLabel ? <strong>{mountLabel}</strong> : 'the classroom phone'}, even when the phone is mounted high on the wall.
          Only faculty registered in User Manager with a faculty role and an Instructor ID can connect. If the QR leaks, use Replace QR.
        </p>
      </div>
    </Modal>
  );
}

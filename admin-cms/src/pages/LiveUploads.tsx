import { useEffect, useState } from 'react';
import { Link } from 'react-router';

import { DeviceRegistryTable } from '../components/DeviceRegistry';
import { PageHead } from '../components/Layout';
import { Pill, StatusPill } from '../components/ui';
import { formatBytes, formatDateTime } from '../lib/format';
import { useStore } from '../lib/store';
import { wakeMountPhones } from '../lib/wake';

const ACTIVE = ['recording', 'saved_locally', 'uploading', 'failed'];
const LIVE_RECORDING_WINDOW_MS = 15 * 60_000;

export function LiveUploadsPage() {
  const { recordings, devices, deviceHealth, settings, users } = useStore();
  // Phones send a heartbeat every 2 minutes; a shorter window showed them offline between beats.
  const onlineWindowMs = settings.deviceOfflineMinutes * 60_000;
  const facultyName = (uid: string) => users.find((u) => u.uid === uid)?.displayName || 'Faculty';
  const [now, setNow] = useState(Date.now());
  const [waking, setWaking] = useState<string[]>([]);
  const [wakeNote, setWakeNote] = useState<{ tone: 'notice' | 'alert'; text: string } | null>(null);

  /** uid = one phone; undefined = every classroom phone that has reported. */
  const wake = async (uid?: string) => {
    const key = uid ?? 'all';
    setWaking((current) => [...current, key]);
    setWakeNote(null);
    try {
      const result = await wakeMountPhones(uid ? [uid] : deviceHealth.map((d) => d.mountUid));
      setWakeNote({ tone: 'notice', text: `Ping sent to ${result.requested} phone${result.requested === 1 ? '' : 's'}. A phone whose recorder app is running shows “Awake” within a few seconds. “Did not answer” means the app is closed, the screen is off or the phone is offline: someone has to check it in the room.` });
    } catch (cause) {
      setWakeNote({ tone: 'alert', text: cause instanceof Error ? `Could not send the ping: ${cause.message}` : 'Could not send the ping.' });
    } finally {
      setWaking((current) => current.filter((item) => item !== key));
    }
  };


  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(t);
  }, []);

  const active = recordings.filter((r) => {
    if (!ACTIVE.includes(r.status)) return false;
    const updated = Date.parse(r.updatedAt || r.recordedAt || '');
    return Number.isFinite(updated) && now - updated <= LIVE_RECORDING_WINDOW_MS;
  });

  return (
    <>
      <PageHead title="Recorder Devices" subtitle="Classroom phones, recordings in progress and uploads, updated in real time" />

      <section className="card" style={{ marginBottom: 16 }}>
        <div className="card-head" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <h2>Classroom phones</h2>
          <button className="btn btn-sm" disabled={waking.includes('all') || deviceHealth.length === 0} onClick={() => void wake()} title="Check that every classroom phone is awake and its recorder app is running">
            {waking.includes('all') ? 'Pinging…' : 'Ping all phones'}
          </button>
        </div>
        {wakeNote && <div className={wakeNote.tone} role="status" style={{ margin: '0 16px 12px' }}>{wakeNote.text}</div>}
        <DeviceRegistryTable devices={deviceHealth} now={now} offlineMinutes={settings.deviceOfflineMinutes} requireUsbMic={settings.requireUsbMic} facultyName={facultyName} onWake={(uid) => void wake(uid)} waking={waking} />
      </section>

      <section className="card" style={{ marginBottom: 16 }}>
        <div className="card-head">
          <h2>In progress</h2>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Lecture</th>
                <th>Faculty</th>
                <th>Classroom</th>
                <th>Status</th>
                <th>Progress</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {active.length === 0 && (
                <tr>
                  <td colSpan={6} className="empty">
                    Nothing is recording or uploading right now.
                  </td>
                </tr>
              )}
              {active.map((r) => (
                <tr key={r.id}>
                  <td>
                    <Link to={`/recordings/${r.id}`} className="cell-title">
                      {r.topic}
                    </Link>
                    {r.errorMessage && <div className="error-text">{r.errorMessage}</div>}
                  </td>
                  <td>{r.facultyName}</td>
                  <td>{r.classroomName}</td>
                  <td>
                    <StatusPill status={r.status} />
                  </td>
                  <td>
                    {r.status === 'uploading' ? (
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <div className="progress" role="progressbar" aria-valuenow={r.uploadProgress} aria-valuemin={0} aria-valuemax={100}>
                          <div style={{ width: `${r.uploadProgress}%` }} />
                        </div>
                        <span className="cell-sub">
                          {r.uploadProgress}% of {formatBytes(r.fileSizeBytes)}
                        </span>
                      </div>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="cell-sub">{formatDateTime(r.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Faculty control sessions</h2>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Device</th>
                <th>Controlled by</th>
                <th>Connection</th>
                <th>State</th>
                <th>Assigned lecture</th>
                <th>Free storage</th>
                <th>Last seen</th>
              </tr>
            </thead>
            <tbody>
              {devices.length === 0 && (
                <tr>
                  <td colSpan={7} className="empty">
                    No classroom phone is under faculty control right now.
                  </td>
                </tr>
              )}
              {devices.map((d) => {
                const online = d.lastSeen > 0 && now - d.lastSeen < onlineWindowMs;
                return (
                  <tr key={d.mountUid}>
                    <td className="cell-title">{d.deviceName}</td>
                    <td>{d.facultyName}</td>
                    <td>{online ? <Pill tone="green">Online</Pill> : <Pill tone="gray">Offline</Pill>}</td>
                    <td style={{ textTransform: 'capitalize' }}>{online ? d.state : '—'}</td>
                    <td>{d.sessionTopic || '—'}</td>
                    <td>{formatBytes(d.freeBytes)}</td>
                    <td className="cell-sub">{d.lastSeen ? formatDateTime(new Date(d.lastSeen).toISOString()) : 'Never'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

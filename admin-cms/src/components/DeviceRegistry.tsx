import { deviceCondition } from '../lib/firebase-data';
import { formatBytes, formatDateTime } from '../lib/format';
import type { DeviceCondition, DeviceHealth } from '../lib/types';
import { wakeState } from '../lib/wake';
import { Pill } from './ui';

const TONE: Record<DeviceCondition, 'green' | 'blue' | 'red' | 'amber' | 'gray'> = {
  Online: 'green',
  Recording: 'red',
  Uploading: 'blue',
  'Storage Warning': 'amber',
  'Microphone Error': 'red',
  Fault: 'red',
  Offline: 'gray',
};

const MIC_LABEL: Record<DeviceHealth['micPermission'], string> = {
  granted: 'Allowed',
  denied: 'Blocked',
  undetermined: 'Not asked yet',
  unknown: 'Unknown',
};

/** Every registered classroom phone with its SRS FR-DEV-007 state. */
export function DeviceRegistryTable({ devices, now, offlineMinutes, requireUsbMic = false, facultyName, onWake, waking = [] }: {
  devices: DeviceHealth[];
  now: number;
  offlineMinutes: number;
  requireUsbMic?: boolean;
  facultyName: (uid: string) => string;
  /** Shows a Ping button per phone (Recorder Devices page). */
  onWake?: (mountUid: string) => void;
  waking?: string[];
}) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Classroom phone</th>
            <th>Classroom</th>
            <th>State</th>
            <th>Controlled by</th>
            <th>Free storage</th>
            <th>Microphone</th>
            <th>Upload queue</th>
            <th>Last error</th>
            <th>App started</th>
            <th>Last heartbeat</th>
          </tr>
        </thead>
        <tbody>
          {devices.length === 0 && (
            <tr>
              <td colSpan={10} className="empty">
                No classroom phone has reported yet. Sign in on the classroom phone with its recorder account and keep the app open.
              </td>
            </tr>
          )}
          {devices.map((d) => {
            const condition = deviceCondition(d, now, offlineMinutes, requireUsbMic);
            return (
              <tr key={d.mountUid}>
                <td>
                  <div className="cell-title">{d.deviceName}</div>
                  <div className="cell-sub">{[d.accountEmail, d.platform && `${d.platform} ${d.osVersion}`, d.appVersion && `app ${d.appVersion}`].filter(Boolean).join(' · ')}</div>
                  {onWake && (() => {
                    const wake = wakeState(d, now);
                    return (
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 6, flexWrap: 'wrap' }}>
                        <button className="btn btn-sm btn-outline" disabled={waking.includes(d.mountUid) || wake === 'waiting'} onClick={() => onWake(d.mountUid)}>
                          {waking.includes(d.mountUid) ? 'Sending…' : 'Ping'}
                        </button>
                        {wake === 'answered' && <span className="cell-sub">Awake (answered {new Date(d.lastHeartbeat).toLocaleTimeString()})</span>}
                        {wake === 'waiting' && <span className="cell-sub">Waiting for answer…</span>}
                        {wake === 'no_answer' && <span className="error-text">Did not answer: app closed, screen off or offline. Check the phone in the room.</span>}
                      </div>
                    );
                  })()}
                </td>
                <td>{d.classroomName || <span className="cell-sub">Not locked</span>}</td>
                <td><Pill tone={TONE[condition]}>{condition}</Pill></td>
                <td>{d.controlledBy ? facultyName(d.controlledBy) : '—'}</td>
                <td>
                  {formatBytes(d.freeBytes)}
                  {d.storageStatus !== 'ok' && <div className="error-text">{d.storageStatus === 'critical' ? 'Too low to record' : 'Running low'}</div>}
                </td>
                <td>
                  {d.usbMic === 'connected' ? `USB: ${d.usbMicName || 'connected'}` : d.usbMic === 'missing' ? <span className={requireUsbMic ? 'error-text' : undefined}>No USB mic (built-in)</span> : 'USB check unavailable'}
                  <div className="cell-sub">Permission: {MIC_LABEL[d.micPermission]}</div>
                </td>
                <td>
                  {d.pendingUploads ? `${d.pendingUploads} waiting` : 'Empty'}
                  {d.failedUploads > 0 && <div className="error-text">{d.failedUploads} with errors</div>}
                </td>
                <td>
                  {d.lastError ? <><div className="error-text">{d.lastError}</div><div className="cell-sub">{formatDateTime(d.lastErrorAt)}</div></> : '—'}
                </td>
                <td className="cell-sub">{formatDateTime(d.bootedAt)}</td>
                <td className="cell-sub">{d.lastHeartbeat ? formatDateTime(new Date(d.lastHeartbeat).toISOString()) : 'Never'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

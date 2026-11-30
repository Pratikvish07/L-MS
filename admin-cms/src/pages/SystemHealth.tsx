import { Activity, CloudOff, HardDrive, MonitorSmartphone, ShieldAlert, UploadCloud } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';

import { useAuth } from '../auth/AuthProvider';

import { DeviceRegistryTable } from '../components/DeviceRegistry';
import { PageHead } from '../components/Layout';
import { Pill, StatusPill } from '../components/ui';
import { subscribeAuditLogs, type AuditEntry } from '../lib/audit';
import { deviceCondition } from '../lib/firebase-data';
import { formatBytes, formatDateTime } from '../lib/format';
import { useStore } from '../lib/store';

function Stat({ icon, label, value, hint, tone }: { icon: ReactNode; label: string; value: ReactNode; hint?: string; tone: string }) {
  return (
    <div className="card stat">
      <span className="stat-icon" style={{ background: `var(--${tone}-soft, #f1f5f9)`, color: `var(--${tone}, #334155)` }} aria-hidden>{icon}</span>
      <div><strong>{value}</strong><span>{label}</span>{hint && <small style={{ display: 'block', color: 'var(--muted)', fontSize: 11, marginTop: 4 }}>{hint}</small>}</div>
    </div>
  );
}

/**
 * Webmaster view (SRS 4.14): service status, the recording pipeline, classroom phone
 * connectivity, storage, and recent security-relevant events. It shows no lecture content.
 */
export function SystemHealthPage() {
  const { recordings, deviceHealth, settings, users, videoApiError, error } = useStore();
  const { status } = useAuth();
  const [now, setNow] = useState(Date.now());
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [auditError, setAuditError] = useState('');
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => subscribeAuditLogs(200, (rows) => { setAudit(rows); setAuditError(''); }, (e) => setAuditError(e.message)), []);

  const pipeline = useMemo(() => {
    const alertMs = settings.uploadAlertHours * 3_600_000;
    const waiting = recordings.filter((r) => ['saved_locally', 'uploading', 'failed'].includes(r.status));
    const overdue = waiting.filter((r) => {
      const since = Date.parse(r.endedAt || r.updatedAt || r.recordedAt);
      return Number.isFinite(since) && now - since > alertMs;
    });
    const stuckRecording = recordings.filter((r) => r.status === 'recording' && now - Date.parse(r.updatedAt || r.startedAt) > 4 * 3_600_000);
    const uploaded = recordings.filter((r) => ['uploaded', 'published', 'archived'].includes(r.status));
    const attempted = uploaded.length + recordings.filter((r) => r.status === 'failed').length;
    return {
      waiting, overdue, stuckRecording,
      failed: recordings.filter((r) => r.status === 'failed'),
      review: recordings.filter((r) => r.status === 'uploaded' && r.publicationStatus !== 'published'),
      storedBytes: uploaded.reduce((sum, r) => sum + (r.fileSizeBytes || 0), 0),
      completionRate: attempted ? Math.round((uploaded.length / attempted) * 100) : 100,
    };
  }, [recordings, settings.uploadAlertHours, now]);

  const conditions = deviceHealth.map((d) => deviceCondition(d, now, settings.deviceOfflineMinutes, settings.requireUsbMic));
  const online = conditions.filter((c) => c !== 'Offline').length;
  const warnings = conditions.filter((c) => c === 'Storage Warning' || c === 'Microphone Error' || c === 'Fault').length;
  const security = audit.filter((a) => a.result === 'error' || /deleted|role|settings|unpublished|metadata/.test(a.action)).slice(0, 12);
  const activeUsers = users.filter((u) => u.active).length;
  const facultyName = (uid: string) => users.find((u) => u.uid === uid)?.displayName || 'Faculty';

  const services = [
    { name: 'Firebase (accounts, data, rules)', ok: !error, detail: error ?? 'Responding' },
    { name: 'Video API (storage and streaming)', ok: !videoApiError, detail: videoApiError ?? 'Responding' },
    { name: 'Audit log', ok: !auditError, detail: auditError ? `${auditError}. Publish the latest firestore.rules.` : `${audit.length} recent entries` },
    { name: 'Classroom phone registry', ok: deviceHealth.length > 0, detail: deviceHealth.length ? `${deviceHealth.length} phones registered` : 'No phone has reported yet' },
  ];

  return (
    <>
      <PageHead title="System Health" subtitle="Services, recording pipeline, classroom phones and security events" />

      <div className="grid stats">
        <Stat icon={<MonitorSmartphone size={22} />} tone="green" label="Classroom phones online" value={`${online} / ${deviceHealth.length}`} hint={warnings ? `${warnings} need attention` : 'No warnings'} />
        <Stat icon={<UploadCloud size={22} />} tone="blue" label="Uploads waiting" value={pipeline.waiting.length} hint={`${pipeline.overdue.length} older than ${settings.uploadAlertHours} h`} />
        <Stat icon={<Activity size={22} />} tone="amber" label="Upload completion rate" value={`${pipeline.completionRate}%`} hint={`${pipeline.failed.length} failed · ${pipeline.review.length} awaiting review`} />
        <Stat icon={<HardDrive size={22} />} tone="primary" label="Video stored" value={formatBytes(pipeline.storedBytes)} hint={`${activeUsers} active accounts`} />
      </div>

      <div className="grid two-col" style={{ marginBottom: 16 }}>
        <section className="card">
          <div className="card-head"><h2>Services</h2></div>
          <div className="table-wrap">
            <table>
              <tbody>
                {services.map((s) => (
                  <tr key={s.name}>
                    <td className="cell-title">{s.name}</td>
                    <td>{s.ok ? <Pill tone="green">OK</Pill> : <Pill tone="red">Problem</Pill>}</td>
                    <td className="cell-sub">{s.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="card">
          <div className="card-head"><h2><ShieldAlert size={16} aria-hidden style={{ verticalAlign: -2 }} /> Security and configuration events</h2><Link className="link" to="/audit">Full audit log</Link></div>
          <div className="table-wrap">
            <table>
              <tbody>
                {security.length === 0 && <tr><td className="empty">No sensitive changes recently.</td></tr>}
                {security.map((a) => (
                  <tr key={a.id}>
                    <td><div className="cell-title">{a.action}</div><div className="cell-sub">{a.actorEmail || a.actorUid}</div></td>
                    <td className="cell-sub">{formatDateTime(a.at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <section className="card" style={{ marginBottom: 16 }}>
        <div className="card-head"><h2><CloudOff size={16} aria-hidden style={{ verticalAlign: -2 }} /> Failed, overdue or stuck lectures</h2></div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Lecture</th><th>Faculty</th><th>Status</th><th>Problem</th><th>Last update</th></tr></thead>
            <tbody>
              {[...new Map([...pipeline.failed, ...pipeline.overdue, ...pipeline.stuckRecording].map((r) => [r.id, r])).values()].map((r) => (
                <tr key={r.id}>
                  <td>{status === 'admin' ? <Link className="cell-title" to={`/recordings/${r.id}`}>{r.topic}</Link> : <span className="cell-title">{r.topic}</span>}</td>
                  <td>{r.facultyName}</td>
                  <td><StatusPill status={r.status} progress={r.uploadProgress} /></td>
                  <td className="error-text">{r.errorMessage || (r.status === 'recording' ? 'Recording for over 4 hours: the classroom phone may have stopped reporting.' : `Not uploaded after ${settings.uploadAlertHours} h. The file is still on the classroom phone.`)}</td>
                  <td className="cell-sub">{formatDateTime(r.updatedAt)}</td>
                </tr>
              ))}
              {!pipeline.failed.length && !pipeline.overdue.length && !pipeline.stuckRecording.length && <tr><td colSpan={5} className="empty">Nothing is failing or overdue.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <div className="card-head"><h2>Classroom phones</h2></div>
        <DeviceRegistryTable devices={deviceHealth} now={now} offlineMinutes={settings.deviceOfflineMinutes} requireUsbMic={settings.requireUsbMic} facultyName={facultyName} />
      </section>
    </>
  );
}

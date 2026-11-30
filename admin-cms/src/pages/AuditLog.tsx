import { Download } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { PageHead } from '../components/Layout';
import { Pill } from '../components/ui';
import { subscribeAuditLogs, type AuditEntry } from '../lib/audit';
import { downloadCsv, formatDateTime } from '../lib/format';

const PAGE_SIZES = [200, 500, 1000];

/** SRS 6.6: read-only view of the append-only audit trail, exportable to CSV. */
export function AuditLogPage() {
  const [max, setMax] = useState(200);
  const [rows, setRows] = useState<AuditEntry[]>([]);
  const [error, setError] = useState('');
  const [term, setTerm] = useState('');
  const [area, setArea] = useState('');

  useEffect(() => subscribeAuditLogs(max, (next) => { setRows(next); setError(''); }, (e) => setError(e.message)), [max]);

  const areas = useMemo(() => [...new Set(rows.map((r) => r.action.split('.')[0]))].sort(), [rows]);
  const shown = useMemo(() => {
    const t = term.trim().toLowerCase();
    return rows.filter((r) => (!area || r.action.startsWith(`${area}.`))
      && (!t || `${r.action} ${r.actorEmail} ${r.entityId} ${JSON.stringify(r.meta)}`.toLowerCase().includes(t)));
  }, [rows, term, area]);

  const exportCsv = () => downloadCsv('audit-log.csv', [
    ['Time', 'Actor', 'Source', 'Action', 'Entity type', 'Entity ID', 'Result', 'Details'],
    ...shown.map((r) => [r.at, r.actorEmail || r.actorUid, r.source, r.action, r.entityType, r.entityId, r.result, JSON.stringify(r.meta)]),
  ]);

  return (
    <>
      <PageHead title="Audit Log" subtitle="Who did what and when. Entries cannot be edited or deleted.">
        <button className="btn btn-outline" onClick={exportCsv} disabled={!shown.length}><Download size={16} /> Export CSV</button>
      </PageHead>
      {error && <div className="alert">{error}. If this says “permission”, publish the latest firestore.rules.</div>}
      <section className="card">
        <div className="toolbar">
          <input className="input search" placeholder="Search action, person, ID or details…" aria-label="Search the audit log" value={term} onChange={(e) => setTerm(e.target.value)} />
          <select className="input" aria-label="Area" value={area} onChange={(e) => setArea(e.target.value)} style={{ width: 'auto' }}>
            <option value="">All areas</option>
            {areas.map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
          <select className="input" aria-label="Entries to load" value={max} onChange={(e) => setMax(Number(e.target.value))} style={{ width: 'auto' }}>
            {PAGE_SIZES.map((n) => <option key={n} value={n}>Latest {n}</option>)}
          </select>
        </div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Entity</th><th>Result</th><th>Details</th></tr></thead>
            <tbody>
              {shown.length === 0 && <tr><td colSpan={6} className="empty">No entries match.</td></tr>}
              {shown.map((r) => (
                <tr key={r.id}>
                  <td className="cell-sub" style={{ whiteSpace: 'nowrap' }}>{formatDateTime(r.at)}</td>
                  <td><div>{r.actorEmail || r.actorUid}</div><div className="cell-sub">{r.source}</div></td>
                  <td><code style={{ fontSize: 12 }}>{r.action}</code></td>
                  <td><div>{r.entityType}</div><div className="cell-sub"><code style={{ fontSize: 11 }}>{r.entityId}</code></div></td>
                  <td>{r.result === 'ok' ? <Pill tone="green">OK</Pill> : <Pill tone="red">Error</Pill>}</td>
                  <td className="cell-sub" style={{ maxWidth: 360, wordBreak: 'break-word' }}>{Object.keys(r.meta).length ? JSON.stringify(r.meta) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}

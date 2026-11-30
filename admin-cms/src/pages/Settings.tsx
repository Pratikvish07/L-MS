import { useEffect, useState } from 'react';

import { useAuth } from '../auth/AuthProvider';
import { PageHead } from '../components/Layout';
import { confirmedWrite } from '../lib/firebase';
import { saveSettings, type FlagKey, type LmsSettings, type NumberKey } from '../lib/settings';
import { useStore } from '../lib/store';

export function SettingsPage() {
  const { user, displayName, signOut, status } = useAuth();
  const { settings } = useStore();
  const [form, setForm] = useState<LmsSettings>(settings);
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [error, setError] = useState('');
  useEffect(() => setForm(settings), [settings]);

  const dirty = JSON.stringify(form) !== JSON.stringify(settings);
  const number = (key: NumberKey) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setForm({ ...form, [key]: Math.max(1, Number(e.target.value) || 1) });
    setState('idle');
  };
  const text = (key: 'alertEmails' | 'alertPhones') => (e: React.ChangeEvent<HTMLInputElement>) => { setForm({ ...form, [key]: e.target.value }); setState('idle'); };
  const Toggle = ({ k, title, help }: { k: FlagKey; title: string; help: string }) => (
    <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
      <input type="checkbox" checked={form[k]} onChange={(e) => { setForm({ ...form, [k]: e.target.checked }); setState('idle'); }} style={{ marginTop: 3 }} />
      <span><strong>{title}</strong><span className="cell-sub" style={{ display: 'block' }}>{help}</span></span>
    </label>
  );
  const save = async () => {
    setState('saving');
    setError('');
    try {
      await confirmedWrite(saveSettings(form));
      setState('saved');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save settings.');
      setState('idle');
    }
  };

  return (
    <>
      <PageHead title="Settings" />
      <div className="grid two-col">
        <section className="card card-pad">
          <h2 style={{ fontSize: 15, marginBottom: 14 }}>Recording policy</h2>
          {error && <div className="alert">{error}</div>}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
              <input type="checkbox" checked={form.autoPublish} onChange={(e) => { setForm({ ...form, autoPublish: e.target.checked }); setState('idle'); }} style={{ marginTop: 3 }} />
              <span>
                <strong>Publish lectures automatically</strong>
                <span className="cell-sub" style={{ display: 'block' }}>
                  On: students see a lecture as soon as its upload is verified. Off: uploads wait as “Ready for review” until an administrator publishes them.
                </span>
              </span>
            </label>
            <Toggle k="requireUsbMic" title="Require the USB collar microphone" help="The classroom phone refuses to start unless a USB microphone is plugged in, instead of silently recording with its built-in mic. Needs the latest Android app build." />
            <label className="field">
              <span>Recording camera on classroom phones</span>
              <select className="input" value={form.recordingCamera} onChange={(e) => { setForm({ ...form, recordingCamera: e.target.value === 'back' ? 'back' : 'front' }); setState('idle'); }}>
                <option value="front">Front camera (screen side)</option>
                <option value="back">Rear camera (sharper, wider)</option>
              </select>
              <span className="cell-sub">Classroom phones switch within seconds when idle. A recording in progress keeps its camera.</span>
            </label>
            <label className="field">
              <span>Minimum free storage on a classroom phone to start recording (MB)</span>
              <input className="input" type="number" min={1} value={form.minFreeStorageMb} onChange={number('minFreeStorageMb')} />
            </label>
            <label className="field">
              <span>Flag uploads not finished after (hours)</span>
              <input className="input" type="number" min={1} value={form.uploadAlertHours} onChange={number('uploadAlertHours')} />
            </label>
            <label className="field">
              <span>Show a classroom phone as offline after no heartbeat for (minutes)</span>
              <input className="input" type="number" min={1} value={form.deviceOfflineMinutes} onChange={number('deviceOfflineMinutes')} />
            </label>
            <h2 style={{ fontSize: 15, margin: '8px 0 0' }}>Notifications</h2>
            <span className="cell-sub">In-app notifications are always on. Email and SMS also need a provider set up on the server (see functions/README.md).</span>
            <Toggle k="notifyPush" title="Push notifications" help="Faculty and students get phone notifications for uploads, failures and new lectures." />
            <Toggle k="notifyEmail" title="Email admin alerts" help="Failed or overdue uploads, offline classroom phones, repeated failed logins." />
            <label className="field">
              <span>Alert email addresses (comma-separated)</span>
              <input className="input" type="text" value={form.alertEmails} onChange={text('alertEmails')} placeholder="it@school.edu, principal@school.edu" />
            </label>
            <Toggle k="notifySms" title="SMS admin alerts" help="Only for urgent problems: a classroom phone lost while recording, repeated failed logins." />
            <label className="field">
              <span>Alert phone numbers (comma-separated, with country code)</span>
              <input className="input" type="text" value={form.alertPhones} onChange={text('alertPhones')} placeholder="+919876543210" />
            </label>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'flex-end' }}>
              {state === 'saved' && !dirty && <span className="cell-sub">Saved</span>}
              <button className="btn" onClick={save} disabled={!dirty || state === 'saving'}>{state === 'saving' ? 'Saving…' : 'Save policy'}</button>
            </div>
          </div>
        </section>
        <section className="card card-pad">
          <h2 style={{ fontSize: 15, marginBottom: 14 }}>Your account</h2>
          <dl className="kv">
            <dt>Name</dt>
            <dd>{displayName}</dd>
            <dt>Email</dt>
            <dd>{user?.email}</dd>
            <dt>Role</dt>
            <dd>{status === 'webmaster' ? 'Webmaster' : 'Administrator'}</dd>
          </dl>
          <div style={{ display: 'flex', gap: 10, marginTop: 18, flexWrap: 'wrap' }}>
            <button className="btn btn-soft-danger" onClick={() => signOut()}>Sign out</button>
          </div>
          <h2 style={{ fontSize: 15, margin: '22px 0 14px' }}>System</h2>
          <dl className="kv">
            <dt>Data</dt>
            <dd>Firebase stores accounts, the academic catalog, lecture metadata and the audit log. The video API stores video files.</dd>
            <dt>Publishing</dt>
            <dd>Only verified uploads can be published. Faculty cannot publish; the Firestore rules enforce this.</dd>
            <dt>Audit</dt>
            <dd>Logins, publishing, metadata corrections, deletions, user changes and device control are recorded and cannot be edited.</dd>
          </dl>
        </section>
      </div>
    </>
  );
}

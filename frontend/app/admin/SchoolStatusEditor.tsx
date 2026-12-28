'use client';

import { useState } from 'react';

export type SchoolStatus = 'not-school' | 'planned' | 'school';
export type SchoolProfile = { status: SchoolStatus; start: string | null };

const label = (profile: SchoolProfile | null, visible: boolean) => {
  if (!profile) return 'Nicht festgelegt · derzeit sichtbar';
  if (profile.status === 'school') return 'Schulkind';
  if (profile.status === 'not-school') return 'Noch kein Schulkind';
  const date = profile.start?.split('-').reverse().join('.');
  return date ? `Schulbeginn: ${date}${visible ? ' · bereits sichtbar' : ''}` : 'Einschulung geplant · Datum offen';
};

export default function SchoolStatusEditor({ name, profile, visible, onSave }: {
  name: string;
  profile: SchoolProfile | null | undefined;
  visible: boolean;
  onSave: (profile: SchoolProfile) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [status, setStatus] = useState<SchoolStatus>('school');
  const [start, setStart] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const fieldStyle = { background: 'var(--family-surface)', borderColor: 'var(--family-border-ui)', color: 'var(--family-text)' };

  if (profile === undefined) return <p className="px-4 pb-3 text-xs" role="status">Schulstatus konnte nicht geladen werden. Bitte Nutzerbereich erneut laden.</p>;

  return (
    <div className="border-t px-4 py-3" style={{ borderColor: 'var(--family-border-ui)' }}>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="min-w-0">
          <div className="text-xs font-semibold">Schulstatus</div>
          <div className="text-sm" style={{ color: 'var(--family-text2)' }}>{label(profile, visible)}</div>
        </div>
        {!editing && <button type="button" aria-label={`Schulstatus für ${name} ändern`} className="min-h-10 rounded-xl border px-3 text-sm" style={fieldStyle}
          onClick={() => { setStatus(profile?.status ?? 'school'); setStart(profile?.start ?? ''); setError(''); setEditing(true); }}>Ändern</button>}
      </div>
      {editing && <div className="mt-3 space-y-3">
        <label className="block text-sm">
          Schulstatus für {name}
          <select className="mt-1 block w-full min-w-0 max-w-sm rounded-xl border p-2" style={fieldStyle} value={status} disabled={saving}
            onChange={e => setStatus(e.target.value as SchoolStatus)}>
            <option value="not-school">Noch kein Schulkind</option>
            <option value="planned">Einschulung geplant</option>
            <option value="school">Schulkind</option>
          </select>
        </label>
        {status === 'planned' && <label className="block text-sm">
          Schulbeginn (optional)
          <input type="date" className="mt-1 block w-full min-w-0 max-w-sm rounded-xl border p-2" style={fieldStyle}
            value={start} onChange={e => setStart(e.target.value)} disabled={saving} />
          <span className="block mt-1 text-xs" style={{ color: 'var(--family-text2)' }}>Ohne Datum bleibt der Stundenplan verborgen. Ab dem eingetragenen Tag erscheint er automatisch.</span>
        </label>}
        <p className="text-xs" style={{ color: 'var(--family-text2)' }}>Vorhandene Stundenpläne bleiben gespeichert. Aufgaben und Punkte ändern sich nicht.</p>
        {error && <p role="alert" className="text-sm" style={{ color: 'var(--family-danger)' }}>{error}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={saving} className="min-h-10 rounded-xl px-4 text-sm font-semibold text-white disabled:opacity-50"
            style={{ background: 'var(--family-accent)' }} onClick={async () => {
              setSaving(true); setError('');
              try {
                await onSave({ status, start: status === 'planned' && start ? start : null });
                setEditing(false);
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Speichern fehlgeschlagen.');
              } finally { setSaving(false); }
            }}>{saving ? 'Speichern…' : 'Speichern'}</button>
          <button type="button" disabled={saving} className="min-h-10 rounded-xl border px-4 text-sm" style={fieldStyle}
            onClick={() => setEditing(false)}>Abbrechen</button>
        </div>
      </div>}
    </div>
  );
}

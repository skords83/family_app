'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import PageHeader from '@/components/ui/PageHeader';
import { useParentAuth } from '@/hooks/useParentAuth';

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? '';

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

interface User {
  id: string;
  name: string;
  avatar: string;
  photo?: string;
  color: string;
  role: string;
}

interface Lesson {
  name: string;
  bg: string;
  fg: string;
}

type Timetable = Record<string, Lesson>; // key: "Mo_0" … "Mo_8"
type AllTimetables = Record<string, Timetable>; // key: userId
type SubjectColorMap = Record<string, { bg: string; fg: string }>;

/* ------------------------------------------------------------------ */
/*  Slots – 9 Einzelstunden (1.–9.)                                   */
/*  Slots 0+1 (1.+2. Stunde) = Hauptunterricht-Paar,                  */
/*  visuell verschmolzen wenn gleiches Fach.                           */
/* ------------------------------------------------------------------ */

const DAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr'] as const;

const SLOTS = [
  '1. (08:00–08:50)',
  '2. (08:50–09:40)',
  '3. (10:15–11:00)',
  '4. (11:05–11:50)',
  '5. (12:10–12:55)',
  '6. (13:00–13:45)',
  '7. (13:45–14:30)',
  '8. (14:30–15:15)',
  '9. (15:15–16:00)',
] as const;

const SLOT_LABELS = ['1.', '2.', '3.', '4.', '5.', '6.', '7.', '8.', '9.'] as const;

/* ------------------------------------------------------------------ */
/*  24 Farben — gut unterscheidbar auf dem Kiosk-Display               */
/* ------------------------------------------------------------------ */

interface ColorOption {
  bg: string;
  fg: string;
  label: string;
}

const COLORS: ColorOption[] = [
  { bg: '#fde8e3', fg: '#d4432f', label: 'Rot' },
  { bg: '#e3f0fd', fg: '#2b7cd4', label: 'Blau' },
  { bg: '#e4f3e6', fg: '#2d8a3e', label: 'Grün' },
  { bg: '#f0e4fd', fg: '#8b3fc4', label: 'Lila' },
  { bg: '#fef5d4', fg: '#b88600', label: 'Gelb' },
  { bg: '#d9f4f8', fg: '#0091a1', label: 'Türkis' },
  { bg: '#eeecea', fg: '#6b6760', label: 'Grau' },
  { bg: '#fce0ee', fg: '#c91a72', label: 'Pink' },
  { bg: '#fde8d4', fg: '#c66318', label: 'Orange' },
  { bg: '#e2e4f6', fg: '#4650a8', label: 'Indigo' },
  { bg: '#e9e0d6', fg: '#7a5a3a', label: 'Braun' },
  { bg: '#d6f0ee', fg: '#0e7367', label: 'Petrol' },
  { bg: '#fbe0d8', fg: '#c03a14', label: 'Terrakotta' },
  { bg: '#e8f4d8', fg: '#5a8c22', label: 'Limette' },
  { bg: '#e0d6f0', fg: '#5a2d8c', label: 'Violett' },
  { bg: '#d4ecfd', fg: '#1a6eb5', label: 'Himmelblau' },
  { bg: '#fdf0d4', fg: '#a87010', label: 'Bernstein' },
  { bg: '#f4d8e8', fg: '#9c1a5e', label: 'Magenta' },
  { bg: '#d8ede0', fg: '#1a6b32', label: 'Waldgrün' },
  { bg: '#e8d8f2', fg: '#6a2894', label: 'Pflaume' },
  { bg: '#fce4d6', fg: '#b04a1a', label: 'Kupfer' },
  { bg: '#d6e6f4', fg: '#2a5a92', label: 'Marine' },
  { bg: '#f0eed6', fg: '#7a7020', label: 'Oliv' },
  { bg: '#f0d8e0', fg: '#a82a52', label: 'Beere' },
];

/* ------------------------------------------------------------------ */
/*  localStorage-Migration (alt 8 Slots → neu 9 Slots)                */
/*  Alt: Mo_0 = HU (1+2 kombiniert), Mo_1 = 3. Std, …                */
/*  Neu: Mo_0 = 1. Std, Mo_1 = 2. Std, Mo_2 = 3. Std, …             */
/* ------------------------------------------------------------------ */

// The previous migration flag was written before persistence was confirmed.
function readLegacyTimetables(): AllTimetables {
  try {
    const old = JSON.parse(localStorage.getItem('family_timetables') ?? '{}');
    const migrated: AllTimetables = Object.create(null);
    if (!isRecord(old)) return migrated;
    for (const [userId, plan] of Object.entries(old)) {
      if (!isRecord(plan) || !Object.keys(plan).length) continue;
      const converted: Timetable = {};
      let valid = true;
      for (const [key, lesson] of Object.entries(plan)) {
        if (!/^(Mo|Di|Mi|Do|Fr)_[0-7]$/.test(key) || !isRecord(lesson) ||
            typeof lesson.name !== 'string' || !lesson.name.trim() ||
            typeof lesson.bg !== 'string' || !/^#[0-9a-f]{6}$/i.test(lesson.bg) ||
            typeof lesson.fg !== 'string' || !/^#[0-9a-f]{6}$/i.test(lesson.fg)) {
          valid = false;
          break;
        }
        const [day, index] = key.split('_');
        const entry = { name: lesson.name, bg: lesson.bg, fg: lesson.fg };
        if (index === '0') converted[`${day}_0`] = entry;
        converted[`${day}_${Number(index) + 1}`] = entry;
      }
      if (valid) migrated[userId] = converted;
    }
    return migrated;
  } catch {
    return {};
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

function collectSubjects(timetables: AllTimetables): string[] {
  const names = new Set<string>();
  for (const tt of Object.values(timetables)) {
    for (const lesson of Object.values(tt)) {
      if (lesson.name) names.add(lesson.name);
    }
  }
  return Array.from(names).sort();
}

function findColor(fg: string): ColorOption {
  return COLORS.find(c => c.fg === fg) ?? COLORS[0];
}

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

export default function TimetablePage() {
  const [mounted, setMounted] = useState(false);
  const { authFetch, ensureToken, clearToken, pinModal } = useParentAuth();
  const [users, setUsers] = useState<User[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [timetables, setTimetables] = useState<AllTimetables>({});
  const [subjectColors, setSubjectColors] = useState<SubjectColorMap>({});
  const [editing, setEditing] = useState<{ day: string; slot: number } | null>(null);
  const [editName, setEditName] = useState('');
  const [editColor, setEditColor] = useState<ColorOption>(COLORS[0]);
  const [fillBoth, setFillBoth] = useState(false);
  const [showLegend, setShowLegend] = useState(false);
  const [legendEditSubject, setLegendEditSubject] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [message, setMessage] = useState('');
  const [legacy, setLegacy] = useState<AllTimetables>({});
  const busy = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);

  /* ---- SSR guard ---- */
  useEffect(() => setMounted(true), []);

  /* ---- Load data from API ---- */
  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    setEditMode(false);
    clearToken();
    try {
      const [usersRes, ttRes, scRes] = await Promise.all([
        fetch(`${API_BASE}/api/users?progress=0`, { cache: 'no-store' }),
        fetch(`${API_BASE}/api/timetable`, { cache: 'no-store' }),
        fetch(`${API_BASE}/api/timetable/subject-colors`, { cache: 'no-store' }),
      ]);
      if (![usersRes, ttRes, scRes].every(res => res.ok)) throw new Error('Load failed');
      const [usersData, ttData, scData] = await Promise.all([
        usersRes.json(), ttRes.json(), scRes.json(),
      ]);
      if (!Array.isArray(usersData) || !isRecord(ttData) || !isRecord(scData) ||
          !Object.values(ttData).every(plan => isRecord(plan) &&
            Object.values(plan).every(lesson => isRecord(lesson) &&
              typeof lesson.name === 'string' && typeof lesson.bg === 'string' && typeof lesson.fg === 'string')) ||
          !Object.values(scData).every(color => isRecord(color) &&
            typeof color.bg === 'string' && typeof color.fg === 'string')) {
        throw new Error('Invalid timetable data');
      }
      const kids = (usersData as User[]).filter(u => u.role === 'child');
      setUsers(kids);
      setActiveId(prev => kids.some(k => k.id === prev) ? prev : kids[0]?.id ?? null);
      setTimetables(ttData as AllTimetables);
      setSubjectColors(scData as SubjectColorMap);
      setLegacy(readLegacyTimetables());
    } catch (err) {
      console.error('[timetable] load error:', err);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [clearToken]);

  useEffect(() => {
    if (mounted) loadAll();
  }, [mounted, loadAll]);

  /* ---- Derived state ---- */
  const activeUser = users.find(u => u.id === activeId);
  const tt: Timetable = activeId && timetables[activeId] ? timetables[activeId] : {};
  const allSubjects = collectSubjects(timetables);

  /* ---- API helpers ---- */
  async function saveTimetableForUser(userId: string, data: Timetable, restore = false) {
    const res = await authFetch(`${API_BASE}/api/timetable/${userId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...(restore ? { 'If-None-Match': '*' } : {}) },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error(`Speichern fehlgeschlagen (${res.status})`);
    setTimetables(prev => ({ ...prev, [userId]: data }));
  }

  async function saveSubjectColorsToApi(colors: SubjectColorMap) {
    const res = await authFetch(`${API_BASE}/api/timetable/subject-colors`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(colors),
    });
    if (!res.ok) throw new Error('Fachfarben konnten nicht gespeichert werden.');
    setSubjectColors(prev => ({ ...prev, ...colors }));
  }

  async function runWrite(action: () => Promise<void>, failure: string) {
    if (busy.current || !editMode || loadError) return;
    busy.current = true;
    setSaving(true);
    setMessage('');
    try {
      await action();
    } catch {
      setMessage(failure);
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  async function toggleEditMode() {
    if (busy.current || loading || loadError) return;
    if (editMode) {
      setEditMode(false);
      setLegendEditSubject(null);
      setEditing(null);
      clearToken();
    } else {
      busy.current = true;
      try {
        if (await ensureToken()) setEditMode(true);
      } finally {
        busy.current = false;
      }
    }
  }

  const recovery = activeId && !Object.prototype.hasOwnProperty.call(timetables, activeId)
    ? legacy[activeId] : undefined;

  function restoreLegacy() {
    if (!activeId || !recovery) return;
    void runWrite(async () => {
      await saveTimetableForUser(activeId, recovery, true);
      setMessage('Lokaler Stundenplan wiederhergestellt.');
    }, 'Wiederherstellung fehlgeschlagen. Bitte neu laden und prüfen; die lokale Kopie bleibt erhalten.');
  }

  /* ---- Edit modal logic ---- */
  function handleEditNameChange(val: string) {
    setEditName(val);
    const normalized = val.trim().toLowerCase();
    const match = Object.entries(subjectColors).find(([k]) => k.toLowerCase() === normalized);
    if (match) {
      const c = findColor(match[1].fg);
      setEditColor(c);
    }
  }

  function selectSuggestion(name: string) {
    setEditName(name);
    const sc = subjectColors[name];
    if (sc) setEditColor(findColor(sc.fg));
    inputRef.current?.focus();
  }

  async function openEdit(day: string, slot: number) {
    // Bearbeiten nur mit Eltern-PIN – vor dem Öffnen fragen, nicht erst beim Speichern
    if (!editMode || saving || busy.current) return;
    setMessage('');
    const key = `${day}_${slot}`;
    const existing = tt[key];
    setEditName(existing?.name ?? '');
    setEditColor(existing ? findColor(existing.fg) : COLORS[0]);
    // Default: 1. Stunde → beide ausfüllen anbieten
    setFillBoth(slot === 0);
    setEditing({ day, slot });
  }

  async function saveLesson() {
    if (!activeId || !editing) return;
    const trimmed = editName.trim();
    if (!trimmed) return deleteLesson();
    const updatedTt = { ...tt };

    const lesson: Lesson = { name: trimmed, bg: editColor.bg, fg: editColor.fg };
    updatedTt[`${editing.day}_${editing.slot}`] = lesson;

    // "Auch 2. Stunde" — wenn Slot 0 und fillBoth aktiv
    if (editing.slot === 0 && fillBoth) {
      updatedTt[`${editing.day}_1`] = lesson;
    }

    await runWrite(async () => {
      await saveTimetableForUser(activeId, updatedTt);
      setEditing(null);
      try {
        await saveSubjectColorsToApi({ [trimmed]: { bg: editColor.bg, fg: editColor.fg } });
      } catch {
        setMessage('Stunde gespeichert, aber die allgemeine Fachfarbe konnte nicht gespeichert werden.');
      }
    }, 'Stunde konnte nicht gespeichert werden. Bitte erneut versuchen.');
  }

  async function deleteLesson() {
    if (!activeId || !editing) return;
    const updatedTt = { ...tt };
    delete updatedTt[`${editing.day}_${editing.slot}`];
    await runWrite(async () => {
      await saveTimetableForUser(activeId, updatedTt);
      setEditing(null);
    }, 'Stunde konnte nicht gelöscht werden. Bitte erneut versuchen.');
  }

  /* ---- Legend color change (propagates to all timetables) ---- */
  async function updateLegendColor(subject: string, color: ColorOption) {
    await runWrite(async () => {
      await saveSubjectColorsToApi({ [subject]: { bg: color.bg, fg: color.fg } });
      for (const [uid, plan] of Object.entries(timetables)) {
        if (!Object.values(plan).some(lesson => lesson.name === subject)) continue;
        const updated = Object.fromEntries(Object.entries(plan).map(([key, lesson]) =>
          [key, lesson.name === subject ? { ...lesson, bg: color.bg, fg: color.fg } : lesson]));
        await saveTimetableForUser(uid, updated);
      }
      setLegendEditSubject(null);
    }, 'Fachfarbe eventuell nur teilweise gespeichert. Bitte erneut versuchen.');
  }

  /* ---- Merge detection for HU (slots 0 + 1) ---- */
  function isMergedPair(day: string): boolean {
    const l0 = tt[`${day}_0`];
    const l1 = tt[`${day}_1`];
    return !!l0?.name && !!l1?.name && l0.name === l1.name;
  }

  /* ---- Subject suggestions for edit modal ---- */
  const suggestions = (() => {
    const query = editName.trim().toLowerCase();
    if (!query) return allSubjects.slice(0, 12);
    return allSubjects
      .filter(s => s.toLowerCase().includes(query) && s.toLowerCase() !== query)
      .slice(0, 8);
  })();

  /* ---- SSR guard ---- */
  if (!mounted) return null;

  /* ---- Render ---- */
  return (
    <div>
      <PageHeader title="Stundenpläne" variant="page" />

      <div className="px-6 pb-6">
        {/* Toolbar: Fachfarben + Saving indicator */}
        <div className="flex items-center justify-between mb-4">
          <div>
            <button type="button" onClick={toggleEditMode} disabled={loading || loadError || saving || !users.length}
              className="px-4 py-2 rounded-xl text-sm font-medium disabled:opacity-50"
              style={{ background: 'var(--family-accent)', color: '#fff' }}>
              {editMode ? 'Bearbeitung beenden' : 'Stundenplan bearbeiten'}
            </button>
            {saving && (
              <span className="text-[11px] font-sans" style={{ color: 'var(--family-text3)' }}>
                Speichern…
              </span>
            )}
          </div>
          <button
            onClick={() => setShowLegend(v => !v)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-sans transition-all"
            style={{
              background: showLegend ? 'var(--family-accent)' : 'var(--family-surface)',
              color: showLegend ? '#fff' : 'var(--family-text2)',
              border: '0.5px solid var(--family-line)',
            }}
          >
            <i className="ti ti-palette" style={{ fontSize: 15 }} />
            Fachfarben
            {allSubjects.length > 0 && (
              <span
                className="ml-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium"
                style={{
                  background: showLegend ? 'rgba(255,255,255,0.2)' : 'var(--family-surface2)',
                  color: showLegend ? '#fff' : 'var(--family-text2)',
                }}
              >
                {allSubjects.length}
              </span>
            )}
          </button>
        </div>

        {message && !editing && <p role="status" className="mb-3 text-sm" style={{ color: 'var(--family-text)' }}>{message}</p>}
        {editMode && <p className="mb-3 text-sm" style={{ color: 'var(--family-text2)' }}>Tippe auf eine Stunde, um sie zu bearbeiten.</p>}
        {!loading && !loadError && recovery && (
          <div className="mb-3 p-3 rounded-xl text-sm" style={{ background: 'var(--family-surface2)', color: 'var(--family-text)' }}>
            Eine ältere lokale Kopie wurde gefunden. {editMode ? (
              <button onClick={restoreLegacy} disabled={saving} className="underline">Lokalen Stundenplan wiederherstellen</button>
            ) : 'Zur Wiederherstellung die Bearbeitung freigeben.'}
          </div>
        )}
        {/* Legend panel */}
        {showLegend && allSubjects.length > 0 && (
          <div
            className="mb-4 rounded-2xl p-4"
            style={{ background: 'var(--family-surface)', border: '0.5px solid var(--family-line)' }}
          >
            <p
              className="text-[11px] font-sans font-semibold uppercase tracking-wider mb-3"
              style={{ color: 'var(--family-text3)' }}
            >
              Fachfarben
            </p>
            <div className="flex flex-wrap gap-2">
              {allSubjects.map(subject => {
                const sc = subjectColors[subject] ?? Object.values(timetables).flatMap(Object.values).find(l => l.name === subject) ?? COLORS[0];
                const isLegendEditing = legendEditSubject === subject;
                return (
                  <div key={subject}>
                    {isLegendEditing ? (
                      <div
                        className="rounded-xl p-2 shadow-md"
                        style={{
                          background: 'var(--family-surface)',
                          border: '0.5px solid var(--family-line)',
                          zIndex: 10,
                          position: 'relative',
                        }}
                      >
                        <div
                          className="text-xs font-sans font-medium mb-2"
                          style={{ color: 'var(--family-text)' }}
                        >
                          {subject}
                        </div>
                        <div className="flex gap-1.5 flex-wrap" style={{ maxWidth: 240 }}>
                          {COLORS.map(c => (
                            <button
                              key={c.fg}
                              disabled={saving}
                              onClick={() => updateLegendColor(subject, c)}
                              className="w-6 h-6 rounded-full transition-all"
                              style={{
                                background: c.bg,
                                border:
                                  sc.fg === c.fg
                                    ? `2px solid ${c.fg}`
                                    : '2px solid transparent',
                              }}
                              title={c.label}
                            />
                          ))}
                        </div>
                        <button
                          onClick={() => setLegendEditSubject(null)}
                          className="mt-2 text-[10px] font-sans"
                          style={{ color: 'var(--family-text3)' }}
                        >
                          Schließen
                        </button>
                      </div>
                    ) : (
                      <button
                        disabled={!editMode || saving}
                        onClick={() => setLegendEditSubject(subject)}
                        className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-sans font-medium transition-all hover:opacity-80"
                        style={{ background: sc.bg, color: sc.fg }}
                      >
                        <span
                          className="w-2 h-2 rounded-full flex-shrink-0"
                          style={{ background: sc.fg }}
                        />
                        {subject}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Child tabs */}
        {users.length > 0 && (
          <div className="flex gap-2 mb-4 flex-wrap">
            {users.map(u => (
              <button
                key={u.id}
                disabled={saving}
                onClick={() => setActiveId(u.id)}
                className="flex items-center gap-2 px-4 py-2 rounded-full text-sm font-sans font-medium transition-all"
                style={{
                  background: activeId === u.id ? u.color : 'var(--family-surface)',
                  color: activeId === u.id ? '#fff' : 'var(--family-text2)',
                  border: '0.5px solid var(--family-line)',
                }}
              >
                {u.photo ? (
                  <img
                    src={u.photo}
                    alt={u.name}
                    className="w-5 h-5 rounded-full object-cover"
                  />
                ) : (
                  <span style={{ fontSize: 16 }}>{u.avatar}</span>
                )}
                {u.name}
              </button>
            ))}
          </div>
        )}

        {/* Content area */}
        {loading ? (
          <div className="flex items-center justify-center h-48">
            <span className="text-sm font-sans" style={{ color: 'var(--family-text3)' }}>
              Lade Stundenpläne…
            </span>
          </div>
        ) : loadError ? (
          <div role="alert" className="p-6 rounded-xl" style={{ background: 'var(--family-surface)', color: 'var(--family-text)' }}>
            Stundenpläne konnten nicht geladen werden. Die gespeicherten Daten sind nicht als leer bestätigt.
            <button className="ml-3 underline" onClick={loadAll}>Erneut laden</button>
          </div>
        ) : users.length === 0 ? (
          <div className="flex items-center justify-center h-48">
            <span className="text-sm font-sans" style={{ color: 'var(--family-text3)' }}>
              Keine Kinder angelegt.
            </span>
          </div>
        ) : (
          /* ---- Timetable grid ---- */
          <>
          {!Object.keys(tt).length && <p className="mb-3 text-sm" style={{ color: 'var(--family-text2)' }}>Noch kein Stundenplan eingetragen.</p>}
          <div
            className="rounded-2xl overflow-hidden"
            style={{ border: '0.5px solid var(--family-line)', background: 'var(--family-surface)' }}
          >
            {/* Header row */}
            <div
              className="grid"
              style={{
                gridTemplateColumns: '90px repeat(5, 1fr)',
                borderBottom: '0.5px solid var(--family-line)',
              }}
            >
              <div
                style={{
                  borderRight: '0.5px solid var(--family-line)',
                  background: 'var(--family-surface2)',
                }}
              />
              {DAYS.map((day, di) => (
                <div
                  key={day}
                  className="py-3 flex items-center justify-center"
                  style={{
                    borderRight: di < 4 ? '0.5px solid var(--family-line)' : 'none',
                    background: 'var(--family-surface2)',
                  }}
                >
                  <span
                    className="text-[11px] font-sans font-semibold uppercase tracking-wider"
                    style={{ color: 'var(--family-text3)' }}
                  >
                    {day}
                  </span>
                </div>
              ))}
            </div>

            {/* Slot rows */}
            {SLOTS.map((slotLabel, si) => {
              // Skip rendering slot 1 row-header + cells when ALL days have merged HU
              // (not feasible cleanly — instead handle per-cell)
              const isSlot1 = si === 1;

              return (
                <div
                  key={si}
                  className="grid"
                  style={{
                    gridTemplateColumns: '90px repeat(5, 1fr)',
                    borderBottom:
                      si < SLOTS.length - 1
                        ? '0.5px solid var(--family-line)'
                        : 'none',
                  }}
                >
                  {/* Time label */}
                  <div
                    className="px-2 py-2 flex items-center justify-end"
                    style={{
                      borderRight: '0.5px solid var(--family-line)',
                      background: 'var(--family-surface2)',
                    }}
                  >
                    <span
                      className="text-[10px] font-sans text-right leading-tight"
                      style={{ color: 'var(--family-text3)' }}
                    >
                      {slotLabel}
                    </span>
                  </div>

                  {/* Day cells */}
                  {DAYS.map((day, di) => {
                    const key = `${day}_${si}`;
                    const lesson = tt[key];

                    // Merge detection: slot 0 merged with slot 1
                    const merged = isMergedPair(day);
                    const isTopOfMerge = si === 0 && merged;
                    const isBottomOfMerge = isSlot1 && merged;

                    // Bottom half of merge: show empty continuation
                    if (isBottomOfMerge) {
                      return (
                        <button
                          key={day}
                          disabled={!editMode || saving}
                          aria-label={`${day}, ${si + 1}. Stunde${lesson ? `: ${lesson.name}` : ""}`}
                          onClick={() => openEdit(day, si)}
                          className="relative p-1.5 text-left group"
                          style={{
                            borderRight:
                              di < 4 ? '0.5px solid var(--family-line)' : 'none',
                            minHeight: 44,
                          }}
                        >
                          {/* Colored continuation bar (no text) */}
                          <div
                            className="w-full h-full rounded-b-lg"
                            style={{
                              background: lesson.bg,
                              marginTop: -6,
                              borderBottomLeftRadius: 8,
                              borderBottomRightRadius: 8,
                            }}
                          />
                        </button>
                      );
                    }

                    return (
                      <button
                        key={day}
                        disabled={!editMode || saving}
                          aria-label={`${day}, ${si + 1}. Stunde${lesson ? `: ${lesson.name}` : ""}`}
                          onClick={() => openEdit(day, si)}
                        className="relative p-1.5 text-left transition-all group"
                        style={{
                          borderRight:
                            di < 4 ? '0.5px solid var(--family-line)' : 'none',
                          minHeight: isTopOfMerge ? 44 : 44,
                        }}
                      >
                        {lesson ? (
                          <div
                            className="w-full h-full px-2 py-1.5 flex items-center"
                            style={{
                              background: lesson.bg,
                              borderRadius: isTopOfMerge
                                ? '8px 8px 0 0'
                                : '8px',
                              marginBottom: isTopOfMerge ? -6 : 0,
                            }}
                          >
                            <span
                              className="text-xs font-sans font-medium truncate"
                              style={{ color: lesson.fg }}
                            >
                              {lesson.name}
                            </span>
                          </div>
                        ) : (
                          <div
                            className={`w-full h-full rounded-lg flex items-center justify-center ${editMode ? "opacity-100" : "opacity-0"}`}
                            style={{ background: 'var(--family-surface2)' }}
                          >
                            <i
                              className="ti ti-plus"
                              style={{ fontSize: 14, color: 'var(--family-text3)' }}
                            />
                          </div>
                        )}
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
          </>
        )}
      </div>

      {/* ---- Edit modal ---- */}
      {editing && (
        <div
          className="fixed inset-0 flex items-center justify-center z-50"
          style={{ background: 'rgba(0,0,0,0.35)' }}
          onClick={e => {
            if (!saving && e.target === e.currentTarget) setEditing(null);
          }}
        >
          <div className="rounded-2xl p-6 w-80 shadow-xl" style={{ background: 'var(--family-surface)' }}>
            <div
              className="text-base font-sans font-medium mb-4"
              style={{ color: 'var(--family-text)' }}
            >
              {editing.day} · {SLOT_LABELS[editing.slot]} Stunde
            </div>

            {/* Subject input */}
            <label
              className="text-[11px] font-sans font-semibold uppercase tracking-wider block mb-1.5"
              style={{ color: 'var(--family-text3)' }}
            >
              Fach
            </label>
            <input
              ref={inputRef}
              autoFocus
              disabled={saving}
              value={editName}
              onChange={e => handleEditNameChange(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && saveLesson()}
              placeholder="z.B. Englisch"
              className="w-full rounded-xl px-3 py-2.5 text-sm font-sans outline-none mb-2"
              style={{
                background: 'var(--family-surface2)',
                color: 'var(--family-text)',
                border: '0.5px solid var(--family-line)',
              }}
            />

            {/* Subject suggestions — tippbare Chips */}
            {suggestions.length > 0 && (
              <div className="flex flex-wrap gap-1 mb-3">
                {suggestions.map(s => {
                  const sc = subjectColors[s];
                  return (
                    <button
                      key={s}
                      disabled={saving}
                      onClick={() => selectSuggestion(s)}
                      className="px-2 py-1 rounded-lg text-[11px] font-sans font-medium transition-all hover:opacity-80"
                      style={{
                        background: sc?.bg ?? 'var(--family-surface2)',
                        color: sc?.fg ?? 'var(--family-text2)',
                      }}
                    >
                      {s}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Color picker */}
            <label
              className="text-[11px] font-sans font-semibold uppercase tracking-wider block mb-2"
              style={{ color: 'var(--family-text3)' }}
            >
              Farbe
            </label>
            <div className="flex flex-wrap gap-1.5 mb-4">
              {COLORS.map(c => (
                <button
                  key={c.fg}
                  disabled={saving}
                  onClick={() => setEditColor(c)}
                  className="w-7 h-7 rounded-full transition-all"
                  style={{
                    background: c.bg,
                    border:
                      editColor.fg === c.fg
                        ? `2.5px solid ${c.fg}`
                        : '2.5px solid transparent',
                  }}
                  title={c.label}
                />
              ))}
            </div>

            {/* "Auch 2. Stunde" checkbox — only when editing slot 0 */}
            {editing.slot === 0 && (
              <label
                className="flex items-center gap-2 mb-4 cursor-pointer select-none"
                onClick={() => { if (!saving) setFillBoth(v => !v); }}
              >
                <span
                  className="w-5 h-5 rounded flex items-center justify-center text-xs transition-all"
                  style={{
                    background: fillBoth ? 'var(--family-accent)' : 'var(--family-surface2)',
                    color: fillBoth ? '#fff' : 'transparent',
                    border: '0.5px solid var(--family-line)',
                  }}
                >
                  ✓
                </span>
                <span className="text-xs font-sans" style={{ color: 'var(--family-text2)' }}>
                  Auch 2. Stunde (HU-Block)
                </span>
              </label>
            )}

            {/* Preview */}
            {editName.trim() && (
              <div
                className="rounded-lg px-3 py-2 mb-4 flex items-center"
                style={{ background: editColor.bg }}
              >
                <span
                  className="text-sm font-sans font-medium"
                  style={{ color: editColor.fg }}
                >
                  {editName.trim()}
                </span>
              </div>
            )}

            {message && <p role="alert" className="mb-3 text-sm" style={{ color: 'var(--family-text)' }}>{message}</p>}
            {/* Actions */}
            <div className="flex gap-2">
              <button disabled={saving} onClick={() => { setEditing(null); setMessage(''); }}
                className="flex-1 py-2.5 rounded-xl text-sm" style={{ color: 'var(--family-text2)' }}>Abbrechen</button>
              <button
                disabled={saving}
                onClick={deleteLesson}
                className="flex-1 py-2.5 rounded-xl text-sm font-sans transition-all"
                style={{ background: 'var(--family-surface2)', color: 'var(--family-text2)' }}
              >
                Löschen
              </button>
              <button
                onClick={saveLesson}
                disabled={saving}
                className="flex-1 py-2.5 rounded-xl text-sm font-sans font-medium transition-all"
                style={{ background: saving ? '#ccc' : 'var(--family-accent)', color: '#fff' }}
              >
                {saving ? 'Speichern…' : 'Speichern'}
              </button>
            </div>
          </div>
        </div>
      )}
      {pinModal}
    </div>
  );
}
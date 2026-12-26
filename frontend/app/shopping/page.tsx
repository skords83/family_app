'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import PageHeader from '@/components/ui/PageHeader';

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? '';

// ── Typen ────────────────────────────────────────────────────────────────────

interface ShopItem {
  id: string;
  name: string;
  done: boolean;
  category: string;
  source: 'manual' | 'norish';
  /** Norish-interne ID (UUID) */
  noriishId?: string;
  /** Norish-Version für optimistic locking */
  noriishVersion?: number;
}

interface NoriishGroceryItem {
  id: string;
  name: string | null;
  unit: string | null;
  amount: number | null;
  isDone: boolean;
  version: number;
}

// ── Konstanten ───────────────────────────────────────────────────────────────

const CATEGORIES = [
  'Kühlregal',
  'Obst & Gemüse',
  'Backwaren',
  'Getränke',
  'Trockenwaren',
  'Haushalt',
  'Sonstiges',
];

const NORISH_CATEGORY = 'Norish';
const LS_KEY = 'family_shopping';

// ── Hilfsfunktionen ──────────────────────────────────────────────────────────

function loadLocal(): ShopItem[] {
  try {
    const stored = localStorage.getItem(LS_KEY);
    if (stored) {
      const parsed: ShopItem[] = JSON.parse(stored);
      return parsed.filter(i => i.source === 'manual');
    }
  } catch { /* ignore */ }
  return [];
}

function saveLocal(items: ShopItem[]) {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(items.filter(i => i.source === 'manual')));
  } catch { /* ignore */ }
}

function noriishToShopItem(ni: NoriishGroceryItem): ShopItem {
  const label = [
    ni.amount != null ? ni.amount : null,
    ni.unit ?? null,
    ni.name ?? 'Unbekannt',
  ].filter(Boolean).join(' ');

  return {
    id: `norish-${ni.id}`,
    name: label,
    done: ni.isDone,
    category: NORISH_CATEGORY,
    source: 'norish',
    noriishId: ni.id,
    noriishVersion: ni.version ?? 1,
  };
}

// ── Komponente ───────────────────────────────────────────────────────────────

export default function ShoppingPage() {
  const [items, setItems] = useState<ShopItem[]>([]);
  const [input, setInput] = useState('');
  const [category, setCategory] = useState('Sonstiges');
  const [loading, setLoading] = useState(true);
  const [noriishError, setNoriishError] = useState(false);
  const [addingToNoriish, setAddingToNoriish] = useState(false);
  const [sendToNoriish, setSendToNoriish] = useState(false);
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  const inputRef = useRef<HTMLInputElement>(null);

  // ── Norish laden ──────────────────────────────────────────────────────────

  const fetchNoriish = useCallback(async (): Promise<ShopItem[]> => {
    try {
      const res = await fetch(`${API_BASE}/api/widgets/meals/groceries`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const groceries: NoriishGroceryItem[] = data.items ?? [];
      setNoriishError(false);
      return groceries.map(noriishToShopItem);
    } catch {
      setNoriishError(true);
      return [];
    }
  }, []);

  // ── Initialer Load ────────────────────────────────────────────────────────

  useEffect(() => {
    (async () => {
      const [manual, norish] = await Promise.all([
        Promise.resolve(loadLocal()),
        fetchNoriish(),
      ]);
      setItems([...manual, ...norish]);
      setLoading(false);
    })();
  }, [fetchNoriish]);

  // ── State-Mutations ───────────────────────────────────────────────────────

  function applyAndSave(newItems: ShopItem[]) {
    setItems(newItems);
    saveLocal(newItems);
  }

  // ── Toggle abhaken ────────────────────────────────────────────────────────

  async function toggle(id: string) {
    const item = items.find(i => i.id === id);
    if (!item || pendingIds.has(id)) return;

    applyAndSave(items.map(i => i.id === id ? { ...i, done: !i.done } : i));

    if (item.source === 'norish' && item.noriishId && item.noriishVersion != null) {
      setPendingIds(prev => new Set(prev).add(id));
      try {
        const res = await fetch(`${API_BASE}/api/widgets/meals/groceries/${item.noriishId}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ version: item.noriishVersion, isDone: !item.done }),
        });
        if (!res.ok) throw new Error('toggle failed');
      } catch {
        applyAndSave(items.map(i => i.id === id ? { ...i, done: item.done } : i));
        setNoriishError(true);
      } finally {
        setPendingIds(prev => { const s = new Set(prev); s.delete(id); return s; });
      }
    }
  }

  // ── Löschen ──────────────────────────────────────────────────────────────

  async function remove(id: string) {
    const item = items.find(i => i.id === id);
    if (!item || pendingIds.has(id)) return;

    applyAndSave(items.filter(i => i.id !== id));

    if (item.source === 'norish' && item.noriishId && item.noriishVersion != null) {
      setPendingIds(prev => new Set(prev).add(id));
      try {
        const res = await fetch(`${API_BASE}/api/widgets/meals/groceries/${item.noriishId}?version=${item.noriishVersion}`, {
          method: 'DELETE',
        });
        if (!res.ok) throw new Error('delete failed');
      } catch {
        applyAndSave([...items]);
        setNoriishError(true);
      } finally {
        setPendingIds(prev => { const s = new Set(prev); s.delete(id); return s; });
      }
    }
  }

  // ── Erledigte löschen ─────────────────────────────────────────────────────

  async function clearDone() {
    const doneItems = items.filter(i => i.done);
    if (doneItems.length === 0) return;

    // Optimistisch sofort alle erledigten entfernen
    applyAndSave(items.filter(i => !i.done));

    // Norish-Items parallel per API löschen
    const doneNorish = doneItems.filter(
      i => i.source === 'norish' && i.noriishId && i.noriishVersion != null
    );

    await Promise.allSettled(
      doneNorish.map(item =>
        fetch(`${API_BASE}/api/widgets/meals/groceries/${item.noriishId}?version=${item.noriishVersion}`, {
          method: 'DELETE',
        })
      )
    );
    // Kein Reload – State ist bereits korrekt durch applyAndSave oben
  }

  // ── Item hinzufügen ───────────────────────────────────────────────────────

  async function addItem() {
    const name = input.trim();
    if (!name) return;

    if (sendToNoriish) {
      setAddingToNoriish(true);
      try {
        const res = await fetch(`${API_BASE}/api/widgets/meals/groceries`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const fresh = await fetchNoriish();
        applyAndSave([...items.filter(i => i.source === 'manual'), ...fresh]);
      } catch {
        setNoriishError(true);
        applyAndSave([...items, {
          id: crypto.randomUUID(),
          name,
          done: false,
          category,
          source: 'manual',
        }]);
      } finally {
        setAddingToNoriish(false);
      }
    } else {
      applyAndSave([...items, {
        id: crypto.randomUUID(),
        name,
        done: false,
        category,
        source: 'manual',
      }]);
    }

    setInput('');
    inputRef.current?.focus();
  }

  // ── Norish manuell neu laden ──────────────────────────────────────────────

  async function refreshNoriish() {
    const fresh = await fetchNoriish();
    applyAndSave([...items.filter(i => i.source === 'manual'), ...fresh]);
  }

  // ── Render-Helfer ─────────────────────────────────────────────────────────

  const pending = items.filter(i => !i.done);
  const done = items.filter(i => i.done);

  const allCats = [NORISH_CATEGORY, ...CATEGORIES]
    .filter(c => items.some(i => i.category === c));

  // ── JSX ───────────────────────────────────────────────────────────────────

  return (
    <div>
      <PageHeader title="Einkaufsliste" variant="page" />

      <div className="px-6 pb-6 max-w-3xl">
      {/* Aktionsleiste */}
      <div className="flex items-center justify-between mb-4">
        <p className="text-sm font-sans" style={{ color: 'var(--family-text3)' }}>
          {pending.length} Artikel offen
          {done.length > 0 && ` · ${done.length} erledigt`}
        </p>
        <div className="flex items-center gap-2">
          <button
            onClick={refreshNoriish}
            title="Norish-Liste neu laden"
            className="w-8 h-8 rounded-lg flex items-center justify-center transition-all hover:bg-black/5"
            style={{ color: noriishError ? 'var(--family-danger)' : 'var(--family-text3)', border: '0.5px solid var(--family-line)' }}
          >
            <i className="ti ti-refresh" style={{ fontSize: 15 }} />
          </button>
          {done.length > 0 && (
            <button
              onClick={clearDone}
              className="text-xs font-sans px-3 py-1.5 rounded-lg transition-all hover:bg-black/5"
              style={{ color: 'var(--family-text3)', border: '0.5px solid var(--family-line)' }}
            >
              Erledigte löschen
            </button>
          )}
        </div>
      </div>

      {/* Norish-Fehlermeldung */}
      {noriishError && (
        <div
          className="mb-4 rounded-xl px-4 py-3 flex items-center gap-3"
          style={{ background: 'var(--family-bad)', border: '0.5px solid var(--family-danger)' }}
        >
          <i className="ti ti-alert-circle" style={{ fontSize: 15, color: 'var(--family-danger)' }} />
          <span className="text-xs font-sans" style={{ color: 'var(--family-danger)' }}>
            Norish konnte nicht erreicht werden. Manuelle Items sind weiterhin verfügbar.
          </span>
        </div>
      )}

      {/* Add item */}
      <div
        className="rounded-2xl p-4 mb-6"
        style={{ background: 'var(--family-surface)', border: '0.5px solid var(--family-line)' }}
      >
        <div className="flex gap-3">
          <input
            ref={inputRef}
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && addItem()}
            placeholder="Produkt hinzufügen..."
            className="flex-1 text-sm font-sans outline-none bg-transparent"
            style={{ color: 'var(--family-text)' }}
          />
          {!sendToNoriish && (
            <select
              value={category}
              onChange={e => setCategory(e.target.value)}
              className="text-xs font-sans outline-none rounded-lg px-2 py-1"
              style={{ background: 'var(--family-surface2)', color: 'var(--family-text2)', border: 'none' }}
            >
              {CATEGORIES.map(c => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          )}
          <button
            onClick={addItem}
            disabled={addingToNoriish}
            className="px-4 py-2 rounded-xl text-sm font-sans font-medium text-white transition-all active:scale-95 disabled:opacity-60"
            style={{ background: 'var(--family-accent)' }}
          >
            {addingToNoriish ? '…' : '+ Hinzufügen'}
          </button>
        </div>

        {/* Norish-Toggle */}
        <div className="mt-3 pt-3 flex items-center gap-2" style={{ borderTop: '0.5px solid var(--family-border)' }}>
          <button
            onClick={() => setSendToNoriish(v => !v)}
            className="w-8 h-4 rounded-full relative transition-all flex-shrink-0"
            style={{ background: sendToNoriish ? 'var(--family-accent)' : 'rgba(0,0,0,0.12)' }}
          >
            <span
              className="absolute top-0.5 w-3 h-3 rounded-full bg-family-surface transition-all"
              style={{ left: sendToNoriish ? '18px' : '2px' }}
            />
          </button>
          <span className="text-xs font-sans" style={{ color: 'var(--family-text2)' }}>
            Direkt zu Norish hinzufügen
          </span>
        </div>
      </div>

      {/* Listen */}
      {loading ? (
        <div className="space-y-2">
          {[0, 1, 2].map(i => (
            <div key={i} className="h-12 rounded-xl animate-pulse" style={{ background: 'var(--family-surface3)' }} />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div
          className="rounded-2xl p-10 text-center"
          style={{ background: 'var(--family-surface)', border: '0.5px solid var(--family-line)' }}
        >
          <div className="text-4xl mb-3">🛒</div>
          <p className="text-sm font-sans" style={{ color: 'var(--family-text3)' }}>Liste ist leer</p>
        </div>
      ) : (
        <div className="space-y-4">
          {allCats.map(cat => {
            const catItems = items.filter(i => i.category === cat);
            if (!catItems.length) return null;
            const isNorish = cat === NORISH_CATEGORY;
            return (
              <div
                key={cat}
                className="rounded-2xl overflow-hidden"
                style={{ background: 'var(--family-surface)', border: '0.5px solid var(--family-line)' }}
              >
                {/* Kategorie-Header */}
                <div
                  className="px-5 py-2.5 flex items-center gap-2"
                  style={{
                    borderBottom: '0.5px solid var(--family-line)',
                    background: 'var(--family-surface2)',
                  }}
                >
                  {isNorish && (
                    <i className="ti ti-plug" style={{ fontSize: 12, color: 'var(--family-danger)' }} />
                  )}
                  <span
                    className="text-xs font-sans font-semibold uppercase tracking-wider"
                    style={{ color: isNorish ? 'var(--family-accent-text)' : 'var(--family-text3)' }}
                  >
                    {cat}
                  </span>
                </div>

                {/* Items */}
                {catItems.map((item, idx) => {
                  const isPending = pendingIds.has(item.id);
                  return (
                    <div
                      key={item.id}
                      className="flex items-center gap-3 px-5 py-3.5 transition-all"
                      style={{
                        borderBottom: idx < catItems.length - 1 ? '0.5px solid var(--family-border)' : 'none',
                        opacity: item.done ? 0.55 : 1,
                      }}
                    >
                      <button
                        onClick={() => toggle(item.id)}
                        disabled={isPending}
                        className="w-5 h-5 rounded flex items-center justify-center flex-shrink-0 transition-all"
                        style={{
                          border: item.done ? 'none' : '1.5px solid var(--family-control)',
                          background: item.done ? 'var(--family-accent)' : 'transparent',
                          opacity: isPending ? 0.4 : 1,
                        }}
                      >
                        {item.done && (
                          <i className="ti ti-check" style={{ fontSize: 11, color: '#fff' }} />
                        )}
                      </button>

                      <span
                        className="flex-1 text-sm font-sans"
                        style={{
                          color: 'var(--family-text)',
                          textDecoration: item.done ? 'line-through' : 'none',
                        }}
                      >
                        {item.name}
                      </span>

                      <button
                        onClick={() => remove(item.id)}
                        disabled={isPending}
                        className="w-7 h-7 rounded-lg flex items-center justify-center opacity-0 hover:opacity-100 transition-all"
                        style={{ color: 'var(--family-text3)' }}
                      >
                        <i className="ti ti-x" style={{ fontSize: 14 }} />
                      </button>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
      </div>
    </div>
  );
}
'use client';

import { useEffect, useId, useState } from 'react';
import { MEMBER_STRIP_WIDTH, memberCardBackground } from '@/components/memberCard';
import { isMemberColor, normalizeHexColor } from '@/components/memberColor';

interface Props {
  /** Current colour as stored (`#rrggbb`); a legacy value is shown unchanged. */
  value: string;
  /** Called with a normalised `#rrggbb` value only. */
  onChange: (color: string) => void;
  /** The quick-pick circles (eight per form, kept as before). */
  presets: readonly string[];
  /** Reports whether the HEX field currently holds a usable value. */
  onValidityChange?: (valid: boolean) => void;
  previewName?: string;
  previewAvatar?: string;
  previewPhoto?: string | null;
}

/** Dark or light glyph for legibility on top of `color`. */
function glyphOn(color: string): string {
  if (!isMemberColor(color)) return '#1a1814';
  const n = parseInt(color.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return 0.299 * r + 0.587 * g + 0.114 * b > 160 ? '#1a1814' : '#ffffff';
}

export default function MemberColorPicker({
  value, onChange, presets, onValidityChange,
  previewName, previewAvatar, previewPhoto,
}: Props) {
  const id = useId();
  const [draft, setDraft] = useState(value);
  const [touched, setTouched] = useState(false);

  // Circles and the native picker update `value`; mirror it into the field
  // unless the field already spells the same colour (e.g. upper case).
  useEffect(() => {
    setDraft((d) => (normalizeHexColor(d) === value.toLowerCase() ? d : value));
  }, [value]);

  // An untouched legacy value is not an input error: it is saved unchanged.
  const valid = !touched || normalizeHexColor(draft) !== null;
  useEffect(() => { onValidityChange?.(valid); }, [valid, onValidityChange]);

  const current = isMemberColor(value) ? value.toLowerCase() : null;
  const isCustom = current !== null && !presets.some((p) => p.toLowerCase() === current);
  const shown = current ?? '#a09d99';

  function pick(color: string) {
    setTouched(true);
    onChange(color.toLowerCase());
  }

  function type(text: string) {
    setTouched(true);
    setDraft(text);
    const n = normalizeHexColor(text);
    if (n) onChange(n);
  }

  return (
    <div className="mb-5">
      <div className="flex gap-1.5 mb-3 flex-wrap" role="group" aria-label="Schnellauswahl Farbe">
        {presets.map((c) => {
          const active = current === c.toLowerCase();
          return (
            <button
              key={c}
              type="button"
              onClick={() => pick(c)}
              aria-label={`Farbe ${c}`}
              aria-pressed={active}
              className="w-9 h-9 rounded-full transition-transform active:scale-90"
              style={{
                background: c,
                border: active ? '3px solid var(--family-text)' : '3px solid transparent',
                transform: active ? 'scale(1.12)' : undefined,
              }}
            />
          );
        })}
      </div>

      <div className="flex items-stretch gap-2 mb-1">
        {/* Native colour picker: the transparent input covers the swatch, so
            the whole 44 px square opens the system dialog on touch. */}
        <label
          className="relative w-11 h-11 rounded-xl flex-shrink-0 flex items-center justify-center cursor-pointer overflow-hidden"
          style={{
            background: shown,
            boxShadow: isCustom ? '0 0 0 3px var(--family-surface), 0 0 0 5px var(--family-text)' : 'inset 0 0 0 1px rgba(0,0,0,0.12)',
          }}
          title="Eigene Farbe wählen"
        >
          <i className="ti ti-color-picker" aria-hidden="true" style={{ fontSize: 18, color: glyphOn(shown) }} />
          <input
            type="color"
            aria-label="Eigene Farbe wählen"
            value={current ?? '#000000'}
            onChange={(e) => pick(e.target.value)}
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
          />
        </label>
        <div className="flex-1 min-w-0">
          <input
            id={`${id}-hex`}
            aria-label="HEX-Farbwert"
            aria-invalid={!valid}
            aria-describedby={`${id}-hint`}
            value={draft}
            onChange={(e) => type(e.target.value)}
            onBlur={() => { const n = normalizeHexColor(draft); if (n) setDraft(n); }}
            placeholder="#9333EA"
            maxLength={9}
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className="w-full h-11 px-3 rounded-xl text-sm font-mono outline-none"
            style={{
              background: 'var(--family-surface2)',
              color: 'var(--family-text)',
              border: valid ? '1px solid rgba(0,0,0,0.1)' : '1.5px solid #dc2626',
            }}
          />
        </div>
      </div>
      <p id={`${id}-hint`} className="text-[11px] font-sans mb-3 min-h-[16px]" style={{ color: valid ? 'var(--family-text3)' : '#dc2626' }}>
        {valid ? (isCustom ? 'Eigene Farbe' : 'HEX-Wert, z. B. #9333EA') : 'Ungültiger Farbwert – bitte #RRGGBB eingeben'}
      </p>

      {/* Live preview: a compact dashboard tile with the same tint and strip. */}
      <div className="text-[11px] font-sans mb-1" style={{ color: 'var(--family-text3)' }}>Vorschau Dashboard</div>
      <div
        data-testid="color-preview"
        className="relative rounded-2xl overflow-hidden border border-black/5 flex items-center gap-3 py-2.5 pr-3"
        style={{ background: memberCardBackground(shown), paddingLeft: MEMBER_STRIP_WIDTH + 10 }}
      >
        <span
          aria-hidden
          data-testid="color-preview-strip"
          className="absolute inset-y-0 left-0"
          style={{ width: MEMBER_STRIP_WIDTH, background: shown }}
        />
        <div
          className="w-9 h-9 rounded-full overflow-hidden flex items-center justify-center flex-shrink-0"
          style={{ border: `2.5px solid ${shown}`, background: 'var(--family-surface)' }}
        >
          {previewPhoto
            ? <img src={previewPhoto} alt="" className="w-full h-full object-cover" />
            : <span className="text-lg">{previewAvatar ?? '👤'}</span>}
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-sm font-sans font-semibold truncate" style={{ color: 'var(--family-text)' }}>
            {previewName?.trim() || 'Name'}
          </div>
          <div className="h-1.5 rounded-full overflow-hidden mt-1" style={{ background: 'rgba(0,0,0,0.08)' }}>
            <div className="h-full rounded-full" style={{ width: '60%', background: shown }} />
          </div>
        </div>
        <span className="text-xs font-sans font-semibold" style={{ color: 'var(--family-text2)' }}>3/5</span>
      </div>
    </div>
  );
}

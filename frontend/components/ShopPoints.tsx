const berlin = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' });

export function coinsByAge(birthdate?: string | null, now = new Date()) {
  if (!birthdate || !/^\d{4}-\d{2}-\d{2}(T|$)/.test(birthdate)) return false;
  const parsed = new Date(birthdate);
  if (!Number.isFinite(parsed.getTime())) return false;
  // The profile API can serialize a PostgreSQL DATE as a midnight timestamp.
  const born = birthdate.includes('T') ? berlin.format(parsed) : birthdate;
  const today = berlin.format(now);
  const age = Number(today.slice(0, 4)) - Number(born.slice(0, 4)) - Number(today.slice(5) < born.slice(5));
  return age >= 0 && age < 6;
}

function Coin({ empty = false }: { empty?: boolean }) {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      <circle
        cx="10"
        cy="10"
        r="9"
        fill={empty ? '#f5f5f4' : '#ffce4d'}
        stroke={empty ? '#a8a29e' : '#ac610b'}
        strokeWidth="1.5"
      />
      {!empty && (
        <path d="M10 3.5L12 7.5L16.5 8L13 11.5L14 16L10 13.8L6 16L7 11.5L3.5 8L8 7.5Z" fill="#b96608" />
      )}
    </svg>
  );
}

// Keep big balances compact without changing what one coin is worth.
export function Coins({ amount, goal = amount }: { amount: number; goal?: number }) {
  if (goal <= 0) return null;
  const compact = goal > 20;
  const count = compact ? amount % 10 : goal;
  return (
    <span aria-hidden="true" className="flex flex-wrap items-center gap-1">
      {compact && amount >= 10 && (
        <span className="inline-flex items-center gap-1 rounded-lg bg-family-warm px-2 py-1 text-sm font-bold text-family-warning">
          {Math.floor(amount / 10)} × 10 <Coin />
        </span>
      )}
      {Array.from({ length: Math.ceil(count / 5) }, (_, i) => (
        <span className="inline-flex gap-px" key={i}>
          {Array.from({ length: Math.min(5, count - i * 5) }, (_, j) => (
            <Coin key={j} empty={!compact && i * 5 + j >= amount} />
          ))}
        </span>
      ))}
    </span>
  );
}

export function CoinPicker({
  value,
  max,
  onChange,
}: {
  value: number;
  max: number;
  onChange: (n: number) => void;
}) {
  const button =
    'w-12 h-12 shrink-0 rounded-xl bg-emerald-800 text-white text-3xl font-semibold disabled:bg-family-surface3 disabled:text-family-text3';
  return (
    <div className="space-y-2 bg-family-warm rounded-xl p-3">
      <div className="flex justify-between items-center gap-2">
        <button
          type="button"
          className={button}
          aria-label="Eine Münze weniger"
          disabled={value <= 1}
          onClick={() => onChange(value - 1)}
        >
          −
        </button>
        <output className="text-center font-semibold text-sm">
          Dein Anteil
          <br />
          <span className="text-xl">{value}</span>
        </output>
        <button
          type="button"
          className={button}
          aria-label="Eine Münze mehr"
          disabled={value >= max}
          onClick={() => onChange(value + 1)}
        >
          +
        </button>
      </div>
      <Coins amount={value} />
    </div>
  );
}

import Link from 'next/link';
import { CalendarDays, CheckCheck, Heater, Settings, ShoppingCart, Utensils } from 'lucide-react';
import type { BoardTask } from '@/hooks/useDonetickBoard';

type Event = { id: string; title: string; start: string; end: string; allDay: boolean; color?: string };
type Board = { enabled?: boolean; error?: string; tasks: BoardTask[] };

const shortcuts = [
  { href: '/calendar', label: 'Kalender', Icon: CalendarDays },
  { href: '/meals', label: 'Essensplan', Icon: Utensils },
  { href: '/shopping', label: 'Einkaufsliste', Icon: ShoppingCart },
  { href: '/heating', label: 'Heizung & Klima', Icon: Heater },
  { href: '/admin', label: 'Elternbereich / Einstellungen', Icon: Settings },
];

export default function ParentOverview({ events, calendarAvailable, board }: { events: Event[]; calendarAvailable: boolean; board: Board }) {
  const count = board.tasks.filter(task => task.pending).length;
  const date = (value: string) => new Date(value).toLocaleDateString('de-DE', {
    weekday: 'short', day: 'numeric', month: 'numeric', timeZone: 'Europe/Berlin',
  });
  const time = (value: string) => new Date(value).toLocaleTimeString('de-DE', {
    hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin',
  });
  return (
    <div className="parent-overview">
      <section className="parent-panel" aria-label="Meine nächsten Termine">
        <h2 className="mb-3 text-lg font-semibold">Meine nächsten Termine</h2>
        {!calendarAvailable && <p role="status" className="text-sm text-family-warning mb-3">Termine derzeit nicht aktuell verfügbar.</p>}
        {events.length ? (
          <ul className="space-y-2">
            {events.slice(0, 5).map(event => (
              <li key={event.id} className="rounded-xl bg-family-surface2 p-3" style={{ borderLeft: '3px solid ' + (event.color || 'var(--family-accent)') }}>
                <p className="text-xs text-family-text2">{date(event.start)} · {event.allDay ? 'Ganztägig' : time(event.start) + ' – ' + time(event.end)}</p>
                <p className="font-medium break-words">{event.title}</p>
              </li>
            ))}
          </ul>
        ) : calendarAvailable && <p className="text-sm text-family-text2">Keine anstehenden eigenen oder Familientermine heute und morgen.</p>}
        <Link href="/calendar" className="inline-block mt-3 text-sm font-semibold underline underline-offset-4">Zum Kalender{events.length > 5 ? ' · weitere Termine' : ''}</Link>
      </section>
      <section className="parent-panel" aria-label="Familienorganisation">
        <h2 className="mb-3 text-lg font-semibold">Familienorganisation</h2>
        {board.enabled !== false && (
          <Link href="/admin" className="parent-shortcut mb-3">
            <CheckCheck size={23} aria-hidden="true" />
            <span>{board.error ? 'Bestätigungsstatus nicht verfügbar' : board.enabled === undefined ? 'Bestätigungen werden geladen …' : count ? count + (count === 1 ? ' offene Bestätigung' : ' offene Bestätigungen') : 'Keine offenen Bestätigungen'}</span>
          </Link>
        )}
        <div className="parent-shortcuts">
          {shortcuts.map(({ href, label, Icon }) => (
            <Link key={href} href={href} className="parent-shortcut">
              <Icon size={21} aria-hidden="true" /><span>{label}</span>
            </Link>
          ))}
        </div>
      </section>
    </div>
  );
}

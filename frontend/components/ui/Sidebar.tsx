'use client';

import { NightControl } from "../burn-in/NightControl";
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Heater, Utensils, type LucideIcon } from 'lucide-react';

/** A Tabler webfont class ("ti-…") or a Lucide icon component. */
type Icon = string | LucideIcon;

const NAV: { href: string; icon: Icon; label: string }[] = [
  { href: '/',          icon: 'ti-layout-dashboard', label: 'Dashboard'     },
  { href: '/calendar',  icon: 'ti-calendar',          label: 'Kalender'      },
  { href: '/timetable', icon: 'ti-school',             label: 'Stundenpläne'  },
  { href: '/meals',     icon: Utensils,              label: 'Essensplan'    },
  { href: '/shopping',  icon: 'ti-shopping-cart',      label: 'Einkaufsliste' },
  { href: '/heating',   icon: Heater,                  label: 'Heizung'       },
  { href: '/weather',   icon: 'ti-cloud',              label: 'Wetter'        },
];
const BOTTOM_NAV: { href: string; icon: Icon; label: string }[] = [
  { href: '/members',  icon: 'ti-users',    label: 'Mitglieder'    },
  { href: '/admin',    icon: 'ti-settings', label: 'Einstellungen' },
];

function NavItem({ href, icon, label, active }: { href: string; icon: Icon; label: string; active: boolean }) {
  const Glyph = icon;
  return (
    <Link
      href={href}
      aria-label={label}
      className="flex items-center justify-center rounded-xl transition-all duration-150"
      style={{
        width: 44, height: 44,
        background: active ? 'rgba(255,255,255,0.13)' : 'transparent',
        color: active ? '#ffffff' : 'rgba(255,255,255,0.6)',
      }}
    >
      {typeof Glyph === 'string'
        ? <i className={`ti ${Glyph}`} style={{ fontSize: 22 }} aria-hidden="true" />
        : <Glyph size={22} strokeWidth={1.75} aria-hidden="true" data-nav-icon="" />}
    </Link>
  );
}

export default function Sidebar() {
  const pathname = usePathname();
  return (
    <nav
      className="flex-shrink-0 flex flex-col items-center gap-1"
      style={{
        width: 64,
        background: '#1e1b18',
        paddingTop: 10,
        paddingBottom: 16,
      }}
    >
      {NAV.map(({ href, icon, label }) => (
        <NavItem key={href} href={href} icon={icon} label={label}
          active={href === '/' ? pathname === '/' : pathname.startsWith(href)} />
      ))}
      <div className="flex-1" />
      <NightControl />
      {BOTTOM_NAV.map(({ href, icon, label }) => (
        <NavItem key={href} href={href} icon={icon} label={label}
          active={pathname.startsWith(href)} />
      ))}
    </nav>
  );
}

'use client';

import { NightControl } from "../burn-in/NightControl";
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { Gift, Heater, Utensils, type LucideIcon } from 'lucide-react';

/** A Tabler webfont class ("ti-…") or a Lucide icon component. */
type Icon = string | LucideIcon;

const NAV: { href: string; icon: Icon; label: string }[] = [
  { href: '/',          icon: 'ti-layout-dashboard', label: 'Dashboard'     },
  { href: '/calendar',  icon: 'ti-calendar',          label: 'Kalender'      },
  { href: '/timetable', icon: 'ti-school',             label: 'Stundenpläne'  },
  { href: '/meals',     icon: Utensils,              label: 'Essensplan'    },
  { href: '/shopping',  icon: 'ti-shopping-cart',      label: 'Einkaufsliste' },
  { href: '/heating',   icon: Heater,                  label: 'Heizung'       },
  { href: '/rewards',   icon: Gift,                    label: 'Belohnungen'   },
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
      aria-current={active ? 'page' : undefined}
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
  const [parents, setParents] = useState<{ id: string; name: string; avatar: string; photo?: string; color: string }[]>([]);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const response = await fetch((process.env.NEXT_PUBLIC_API_URL ?? '') + '/api/users?progress=0');
        if (!response.ok) return;
        const data = await response.json();
        if (active && Array.isArray(data)) setParents(data.filter(u => u.role === 'parent'));
      } catch { /* retain the last successful list */ }
    };
    void refresh();
    const timer = setInterval(refresh, 60_000);
    return () => { active = false; clearInterval(timer); };
  }, []);
  return (
    <nav
      className="family-sidebar flex-shrink-0 flex flex-col items-center gap-1" aria-label="Hauptnavigation"
      style={{
        width: 64,
      }}
    >
      {NAV.map(({ href, icon, label }) => (
        <NavItem key={href} href={href} icon={icon} label={label}
          active={href === '/' ? pathname === '/' : pathname.startsWith(href)} />
      ))}
      <div className="flex-1" />
      {parents.map(parent => (
        <Link key={parent.id} href={'/user?id=' + parent.id} title={parent.name} aria-label={parent.name + ' · Profil'} className="family-parent-link" style={{ background: parent.color + '33' }}>
          {parent.photo ? <img src={parent.photo} alt="" /> : <span aria-hidden="true">{parent.avatar || parent.name[0]}</span>}
        </Link>
      ))}
      <NightControl />
      {BOTTOM_NAV.map(({ href, icon, label }) => (
        <NavItem key={href} href={href} icon={icon} label={label}
          active={pathname.startsWith(href)} />
      ))}
    </nav>
  );
}

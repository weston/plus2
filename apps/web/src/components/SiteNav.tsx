'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, ChevronDown, CircleUserRound, Flag, LogOut, Menu, Settings2, Shield, X } from 'lucide-react';
import { useAuthStore } from '@/stores/auth';
import { ThemeSwitcher } from './ThemeSwitcher';

export function Brand({ href = '/' }: { href?: string }) {
  return (
    <Link href={href} className="brand" aria-label="Plus2 home">
      <svg width="38" height="38" viewBox="0 0 38 38" fill="currentColor" aria-hidden>
        <path d="m19 1 16.5 9L19 19 2.5 10ZM2 13l6.1 3.35v5.1l4.25 2.3v-5.1l4.95 2.7V37L2 28.5Z" />
        <path d="M20.7 21.35 36 13v6l-9.55 5.25v2.5L36 21.5v7L20.7 37Z" />
      </svg>
      <span>plus<span>2</span></span>
    </Link>
  );
}

const sections = [
  { label: 'Play', href: '/dashboard' },
  { label: 'Practice', href: '/zen' },
  { label: 'Leaderboard', href: '/leaderboard' },
];

export function SiteNav() {
  const user = useAuthStore(s => s.user);
  const hydrated = useAuthStore(s => s._hasHydrated);
  const player = hydrated ? user : null;
  const logout = useAuthStore(s => s.logout);
  const path = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const click = (e: PointerEvent) => {
      if (!holder.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', click);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', click);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  const links = sections.map(({ label, href }) => {
    const play = href === '/dashboard';
    const active = path === href || (play && ['/challenge', '/solo', '/solo/race', '/match'].includes(path));
    return <Link key={href} aria-current={active ? 'page' : undefined} href={play && !player ? '/login' : href}>
      {label}
    </Link>;
  });

  return (
    <header className="site-head">
      <div className="wrap site-bar">
        <Brand href={player ? '/dashboard' : '/'} />
        <nav className="main-links" aria-label="Main">{links}</nav>
        <div className="user-actions">
          <ThemeSwitcher />
          {!player && <Link href="/login" className="login-link">Sign in <ArrowUpRight size={15} /></Link>}
          <div className={player ? 'relative' : 'relative mobile-only'} ref={holder}>
            <button className="user-trigger" aria-label={player ? 'Open player menu' : 'Open menu'}
              aria-expanded={open} onClick={() => setOpen(v => !v)}>
              {player ? <>
                <span className="initial">{player.username.slice(0,1).toUpperCase()}</span>
                <span className="truncate max-w-32 desktop-only">{player.username}</span>
                <ChevronDown size={15} />
              </> : open ? <X size={21} /> : <Menu size={21} />}
            </button>
            {open && (
              <div className="player-popover">
                <nav className="mobile-only" aria-label="Navigate">{links}</nav>
                {player && <>
                  <Link href={'/profile/' + encodeURIComponent(player.username)}><CircleUserRound /> My profile</Link>
                  <Link href="/challenge"><Flag /> Play a friend</Link>
                  <Link href="/settings"><Settings2 /> Settings</Link>
                  {player.isAdmin && <Link href="/admin/reports"><Shield /> Reports</Link>}
                  <button onClick={() => { logout(); router.replace('/login'); }}><LogOut /> Sign out</button>
                </>}
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}

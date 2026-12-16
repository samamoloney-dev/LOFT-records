import { useEffect, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { ChangePassword } from './ChangePassword';

// The phone layout's app-style bar along the bottom: the four most used pages
// this person can open, and "More" for everything else.
const PREFERRED = ['/', '/crew', '/checks', '/planning', '/trainees', '/fs-upgrades', '/certificates', '/meeting-minutes'];
const SHORT = { '/trainees': 'Trainees', '/meeting-minutes': 'Minutes', '/fs-upgrades': 'Upgrades', '/certificates': 'Certificates', '/checks': 'Checks' };

const ICONS = {
  '/': 'M3 11l9-8 9 8M5 9.5V21h5v-6h4v6h5V9.5',
  '/crew': 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-1a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6v1M16 3.5a4 4 0 0 1 0 7M18 14.5a6 6 0 0 1 4 5.5v1',
  '/checks': 'M9 4h6v3H9zM9 5H5v16h14V5h-4M8.5 14l2.5 2.5 4.5-5',
  '/planning': 'M4 5h16v16H4zM4 10h16M8 3v4M16 3v4',
  '/trainees': 'M2 9l10-5 10 5-10 5zM6 11.5V17c3 2.5 9 2.5 12 0v-5.5M22 9v6',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  page: 'M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h7',
};

function Icon({ name }) {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth={name === 'more' ? 3 : 1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICONS[name] || ICONS.page} />
    </svg>
  );
}

export function AppTabs({ items, checksCount, userLabel, onSignOut }) {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => { setOpen(false); }, [pathname]);

  const tabs = PREFERRED.map((to) => items.find((i) => i.to === to)).filter(Boolean).slice(0, 4);
  const onTab = tabs.some((t) => (t.end ? pathname === t.to : pathname.startsWith(t.to)));
  const label = (item) => SHORT[item.to] || item.label;
  const badge = (item) => item.to === '/checks' && checksCount > 0 && <span className="app-tab-badge">{checksCount}</span>;

  return (
    <>
      {open && (
        <div className="app-more-shade" onClick={() => setOpen(false)}>
          <div className="app-more" role="dialog" aria-label="More" onClick={(e) => e.stopPropagation()}>
            <div className="app-more-who">{userLabel}</div>
            <nav>
              {items.map((item) => (
                <NavLink key={item.to} to={item.to} end={item.end} onClick={() => setOpen(false)}>
                  <Icon name={item.to} />
                  <span>{item.to === '/checks' ? 'Checks' : item.label}</span>
                  {badge(item)}
                </NavLink>
              ))}
            </nav>
            <div className="app-more-account">
              <ChangePassword />
              <button type="button" onClick={onSignOut}>Sign out</button>
            </div>
          </div>
        </div>
      )}
      <nav className="app-tabs" aria-label="Main">
        {tabs.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => (isActive && !open ? 'active' : '')} onClick={() => setOpen(false)}>
            <Icon name={item.to} />
            <span>{label(item)}</span>
            {badge(item)}
          </NavLink>
        ))}
        <button type="button" className={open || !onTab ? 'active' : ''} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <Icon name="more" />
          <span>More</span>
        </button>
      </nav>
    </>
  );
}

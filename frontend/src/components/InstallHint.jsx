import { useState } from 'react';

// Shown in Safari on an iPhone or iPad, until dismissed: how to save the site
// as an app. It never shows once the site is opened from the Home Screen.
const KEY = 'loft_install_hint_dismissed';
const isApple = () => /iPad|iPhone|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); // iPadOS says it is a Mac
const isInstalled = () => navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;

export function InstallHint() {
  const [hidden, setHidden] = useState(() => !isApple() || isInstalled() || !!localStorage.getItem(KEY));
  if (hidden) return null;
  return (
    <div className="card install-hint">
      <div>
        <strong>Save this as an app</strong>
        <div>Tap the Share button (the square with an arrow), then <b>Add to Home Screen</b>. Sign in once when you first open it.</div>
      </div>
      <button type="button" onClick={() => { localStorage.setItem(KEY, '1'); setHidden(true); }}>Not now</button>
    </div>
  );
}

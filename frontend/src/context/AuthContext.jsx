import { createContext, useContext, useEffect, useState } from 'react';
import { api } from '../api/client';
import { NetworkError, setOfflineUser, clearCache, hasPending, writeCache } from '../lib/offline';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // No point calling /me with no token at all - skip straight to
    // logged-out instead of a guaranteed 401 round trip on every fresh visit.
    if (!api.hasToken()) { setLoading(false); return; }
    api.get('/api/auth/me')
      .then((data) => { setOfflineUser(data.user.id); setUser(data.user); })
      .catch((err) => {
        // No signal is not the same as being signed out: keep the sign-in.
        if (!(err instanceof NetworkError)) api.clearToken();
        setUser(null);
      })
      .finally(() => setLoading(false));
  }, []);

  // The login ran out (see api/client.js) - drop to the sign-in page.
  useEffect(() => {
    // Changes filled in without signal stay on the phone for when they sign
    // back in.
    const onExpired = () => { setOfflineUser(null); setUser(null); };
    window.addEventListener('loft:session-expired', onExpired);
    return () => window.removeEventListener('loft:session-expired', onExpired);
  }, []);

  async function login(email, password) {
    const data = await api.post('/api/auth/login', { email, password });
    api.setToken(data.token);
    setOfflineUser(data.user.id);
    writeCache('/api/auth/me', { user: data.user }); // so the app can open again without signal
    setUser(data.user);
  }

  async function logout() {
    if (hasPending() && !window.confirm('You have changes filled in without signal that have not been sent yet. If you sign out now they stay on this phone, but you can\'t sign in again without signal, and they won\'t reach the system until you do. Sign out anyway?')) return;
    await api.post('/api/auth/logout').catch(() => {});
    api.clearToken();
    clearCache();
    setOfflineUser(null);
    setUser(null);
  }

  return (
    <AuthContext.Provider value={{ user, loading, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

const PROD_API_URL = 'https://ojhxryeefkzhgwxwgsxj.supabase.co/functions/v1/area-manager-api';
const defaultApiUrl = import.meta.env.PROD ? PROD_API_URL : 'http://localhost:5002';
const rawEnvUrl = import.meta.env.VITE_API_URL?.trim();
const envUrl = rawEnvUrl && !rawEnvUrl.includes('area-menager.onrender.com') ? rawEnvUrl : '';
const isLocalHost =
  typeof window !== 'undefined' &&
  /^(localhost|127\.0\.0\.1|\[?::1\]?)$/i.test(window.location.hostname);
const isEnvLocal =
  Boolean(envUrl) &&
  /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(envUrl);
const resolvedUrl = envUrl && !(isEnvLocal && !isLocalHost) ? envUrl : defaultApiUrl;

export const API_URL = resolvedUrl.replace(/\/+$/, '');
export const APP_NAME = import.meta.env.VITE_APP_NAME || 'Area Manager';

export function isAreaManagerAuthenticated() {
  return (
    localStorage.getItem('role') === 'Area Manager' &&
    Boolean(localStorage.getItem('token'))
  );
}

export function clearSession() {
  localStorage.removeItem('token');
  localStorage.removeItem('role');
  localStorage.removeItem('staffId');
  localStorage.removeItem('name');
  localStorage.removeItem('branch');
}

export async function authFetch(url, options = {}) {
  const token = localStorage.getItem('token');
  const headers = {
    ...(options.headers || {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  };

  const res = await fetch(url, { ...options, headers });
  if (res.status === 401) {
    clearSession();
    if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
      window.location.replace('/login');
    }
  }
  return res;
}

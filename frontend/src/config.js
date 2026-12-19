const defaultApiUrl = 'http://localhost:5002';
const envUrl = import.meta.env.VITE_API_URL?.trim();

if (import.meta.env.PROD && !envUrl) {
  console.error(
    'VITE_API_URL is not configured for production build. Set VITE_API_URL in your Vercel environment variables to your Render backend URL.'
  );
}

export const API_URL = (envUrl || defaultApiUrl).replace(/\/+$/, '');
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

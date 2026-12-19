import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { FaUserShield, FaLock, FaIdBadge } from 'react-icons/fa';
import { API_URL } from '../config';

export default function AreaManagerLogin() {
  const navigate = useNavigate();
  const [staffId, setStaffId] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleLogin = async (e) => {
    e.preventDefault();
    setError('');

    if (!staffId || !password) {
      setError('Please fill in all fields.');
      return;
    }

    setLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ staffId, password, role: 'Area Manager' })
      });
      const data = await res.json().catch(() => ({}));

      if (res.ok && data.token) {
        localStorage.setItem('token', data.token);
        localStorage.setItem('role', data.role);
        localStorage.setItem('staffId', data.staffId);
        localStorage.setItem('name', data.name);
        localStorage.setItem('branch', data.branch || '');
        navigate('/dashboard');
      } else if (res.ok) {
        setError('Login response missing session token. Please update the backend.');
      } else {
        setError(data.message || data.error || 'Invalid credentials or unauthorized role.');
      }
    } catch (err) {
      setError('Unable to reach the server. Please check your connection or try again shortly.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-950 via-indigo-950 to-black text-white p-4 relative overflow-hidden">
      <div className="absolute top-[-10%] left-[-10%] w-96 h-96 bg-amber-500/15 rounded-full blur-3xl pointer-events-none animate-pulse"></div>
      <div className="absolute bottom-[-10%] right-[-10%] w-96 h-96 bg-indigo-500/20 rounded-full blur-3xl pointer-events-none scale-150 animate-pulse delay-1000"></div>

      <div className="w-full max-w-md bg-white/10 backdrop-blur-xl border border-white/20 p-8 rounded-3xl shadow-[0_0_40px_rgba(245,158,11,0.15)] z-10 transition-all hover:shadow-[0_0_60px_rgba(99,102,241,0.25)]">
        <div className="text-center mb-10">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-gradient-to-tr from-amber-500 to-indigo-500 mb-4 shadow-lg">
            <FaUserShield className="text-3xl text-white" />
          </div>
          <h2 className="text-3xl font-extrabold tracking-tight">Area Manager Portal</h2>
          <p className="text-sm text-amber-200/80 mt-2">Amount Approval &amp; Schedule Date • Area Manager Only</p>
        </div>

        {error && (
          <div className="bg-red-500/10 border border-red-500/50 text-red-200 text-sm px-4 py-3 rounded-xl mb-6 flex items-center">
            <span className="mr-2">⚠️</span> {error}
          </div>
        )}

        <form onSubmit={handleLogin} className="space-y-6">
          <div className="space-y-2">
            <label className="text-xs font-semibold text-amber-300 uppercase tracking-wider">Area Manager ID</label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                <FaIdBadge className="text-slate-400" />
              </div>
              <input
                type="text"
                autoComplete="username"
                value={staffId}
                onChange={(e) => setStaffId(e.target.value)}
                className="w-full pl-11 pr-4 py-3 bg-slate-800/50 border border-slate-600 rounded-xl focus:ring-2 focus:ring-amber-500 focus:border-transparent text-white placeholder-slate-500 transition-colors"
                placeholder="e.g. STF005"
              />
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-xs font-semibold text-amber-300 uppercase tracking-wider">Password</label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                <FaLock className="text-slate-400" />
              </div>
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full pl-11 pr-4 py-3 bg-slate-800/50 border border-slate-600 rounded-xl focus:ring-2 focus:ring-amber-500 focus:border-transparent text-white placeholder-slate-500 transition-colors"
                placeholder="••••••••"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full flex justify-center py-3.5 px-4 rounded-xl shadow-lg border border-transparent text-sm font-black uppercase tracking-wider bg-gradient-to-r from-amber-500 to-orange-600 hover:from-amber-400 hover:to-orange-500 text-slate-950 focus:outline-none transition-all duration-300 disabled:opacity-50 disabled:cursor-not-allowed transform hover:-translate-y-0.5"
          >
            {loading ? 'Authenticating...' : 'Area Manager Login'}
          </button>
        </form>
      </div>
    </div>
  );
}

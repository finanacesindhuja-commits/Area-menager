import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  FaSignOutAlt, FaChartLine, FaFileInvoiceDollar,
  FaCalendarAlt, FaFingerprint, FaTimes
} from 'react-icons/fa';
import { API_URL, authFetch, clearSession, isAreaManagerAuthenticated } from '../config';

export default function Sidebar({ isSidebarOpen, setIsSidebarOpen, refreshKey }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [counts, setCounts] = useState({ loans: 0, schedules: 0 });
  const [loading, setLoading] = useState(true);

  const fetchCounts = async () => {
    if (!isAreaManagerAuthenticated()) {
      setLoading(false);
      return;
    }
    try {
      const res = await authFetch(`${API_URL}/api/stats`);
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setCounts({
          loans: data.pendingSanctionCount || 0,
          schedules: data.pendingScheduleCount || 0
        });
      }
    } catch (err) {
      console.error('Counts fetch error:', err);
    } finally {
      setLoading(false);
    }
  };

  const isFirstMount = React.useRef(true);
  useEffect(() => {
    if (isFirstMount.current) {
      isFirstMount.current = false;
      return;
    }
    if (location.pathname === '/amount-approval') {
      setCounts(prev => ({ ...prev, loans: Math.max(0, prev.loans - 1) }));
    } else if (location.pathname === '/schedule-date') {
      setCounts(prev => ({ ...prev, schedules: Math.max(0, prev.schedules - 1) }));
    }
    const timer = setTimeout(() => fetchCounts(), 600);
    return () => clearTimeout(timer);
  }, [refreshKey, location.pathname]);

  useEffect(() => {
    fetchCounts();
    const interval = setInterval(fetchCounts, 15000);
    return () => clearInterval(interval);
  }, []);

  const menuItems = [
    {
      id: 'dashboard',
      label: 'Sanction Tracker',
      icon: <FaChartLine />,
      path: '/dashboard',
      color: 'indigo'
    },
    {
      id: 'amount-approval',
      label: 'Amount Approval',
      icon: <FaFileInvoiceDollar />,
      path: '/amount-approval',
      badge: 'loans',
      badgeLabel: (v) => `${v} Centers`,
      badgeColor: 'amber',
      urgency: (v) => v > 0
    },
    {
      id: 'schedule-date',
      label: 'Schedule Date',
      icon: <FaCalendarAlt />,
      path: '/schedule-date',
      badge: 'schedules',
      badgeLabel: (v) => `${v} Pending`,
      badgeColor: 'indigo',
      urgency: (v) => v > 0
    }
  ];

  const colorMap = {
    amber:  { active: 'text-amber-400',  bg: 'bg-amber-500/15',  border: 'border-amber-500/30',  dot: 'bg-amber-400',  badge: 'bg-amber-500/20 text-amber-300 border-amber-500/30' },
    indigo: { active: 'text-indigo-400', bg: 'bg-indigo-500/15', border: 'border-indigo-500/30', dot: 'bg-indigo-400', badge: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30' }
  };

  const handleLogout = () => {
    clearSession();
    navigate('/login');
  };

  return (
    <aside className={`w-72 bg-[#050508]/90 backdrop-blur-2xl border-r border-white/[0.05] flex flex-col fixed h-full z-[70] transition-transform duration-300 lg:translate-x-0 ${isSidebarOpen ? 'translate-x-0' : '-translate-x-full'}`}>
      <div className="p-6 flex-1 overflow-y-auto">
        <div className="flex items-center justify-between mb-8">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-gradient-to-br from-amber-500 to-indigo-600 rounded-xl flex items-center justify-center shadow-lg shadow-amber-500/20 border border-white/10">
              <FaFingerprint className="text-white text-xl" />
            </div>
            <div>
              <span className="text-white font-extrabold tracking-tighter text-sm uppercase block">Area Manager</span>
              <span className="text-amber-400 font-black tracking-tighter text-xs uppercase">Control Portal</span>
            </div>
          </div>
          <button onClick={() => setIsSidebarOpen(false)} className="lg:hidden text-slate-400 hover:text-white p-2 rounded-lg hover:bg-white/5 transition-all">
            <FaTimes />
          </button>
        </div>

        {!loading && (counts.loans > 0 || counts.schedules > 0) && (
          <div className="mb-6 bg-amber-500/5 border border-amber-500/15 rounded-2xl p-3">
            <div className="flex items-center gap-2 mb-2">
              <span className="w-2 h-2 bg-amber-400 rounded-full animate-pulse"></span>
              <span className="text-[9px] font-black text-amber-400 uppercase tracking-widest">Live Alerts</span>
            </div>
            <div className="space-y-1">
              {counts.loans > 0 && (
                <div className="flex items-center justify-between">
                  <span className="text-[10px] text-slate-400 font-semibold">Amount Approval</span>
                  <span className="text-[10px] font-black text-amber-400">{counts.loans} Centers Ready</span>
                </div>
              )}
              {counts.schedules > 0 && (
                <div className="flex items-center justify-between">
                  <span className="text-[10px] text-slate-400 font-semibold">Schedule Pending</span>
                  <span className="text-[10px] font-black text-indigo-400">{counts.schedules} Centers</span>
                </div>
              )}
            </div>
          </div>
        )}

        <nav className="space-y-1.5">
          {menuItems.map(item => {
            const isActive = location.pathname === item.path;
            const badgeValue = item.badge ? counts[item.badge] : 0;
            const hasAlert = item.urgency ? item.urgency(badgeValue) : false;
            const color = item.badgeColor || item.color || 'indigo';
            const cls = colorMap[color];

            return (
              <button
                key={item.id}
                onClick={() => { navigate(item.path); setIsSidebarOpen(false); }}
                className={`w-full flex items-center gap-3 px-4 py-3.5 rounded-xl text-sm font-semibold transition-all relative border group ${
                  isActive
                    ? `${cls.bg} text-white ${cls.border} shadow-sm`
                    : 'text-slate-400 hover:text-slate-200 bg-transparent border-transparent hover:bg-white/[0.03] hover:border-white/[0.03]'
                }`}
              >
                {isActive && (
                  <div className={`absolute left-0 w-1 h-7 ${cls.dot} rounded-r-full shadow-lg`}></div>
                )}
                <span className={`text-base transition-colors ${isActive ? cls.active : 'text-slate-500 group-hover:text-slate-300'}`}>
                  {item.icon}
                </span>
                <span className="flex-1 text-left">{item.label}</span>
                {item.badge && !loading && badgeValue > 0 && (
                  <span className={`text-[9px] font-black px-2 py-0.5 rounded-full border ${cls.badge} ${hasAlert ? 'animate-pulse' : ''}`}>
                    {item.badgeLabel(badgeValue)}
                  </span>
                )}
                {!isActive && hasAlert && !loading && (
                  <span className={`absolute top-2 right-2 w-2 h-2 ${cls.dot} rounded-full animate-pulse lg:hidden`}></span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="p-6 border-t border-white/[0.05]">
        <button
          onClick={handleLogout}
          className="w-full flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-semibold text-red-400 border border-transparent hover:border-red-500/20 hover:text-red-300 hover:bg-red-500/5 transition-all"
        >
          <FaSignOutAlt /> Logout
        </button>
      </div>
    </aside>
  );
}

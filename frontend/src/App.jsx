import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import AreaManagerLogin from './page/AreaManagerLogin';
import Dashboard from './page/Dashboard';
import AmountApproval from './page/AmountApproval';
import ScheduleDate from './page/ScheduleDate';

function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<Navigate to="/login" replace />} />
        <Route path="/login" element={<AreaManagerLogin />} />
        <Route path="/dashboard" element={<Dashboard />} />
        <Route path="/amount-approval" element={<AmountApproval />} />
        <Route path="/loans" element={<Navigate to="/amount-approval" replace />} />
        <Route path="/schedule-date" element={<ScheduleDate />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

export default App;

const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const compression = require('compression');
const NodeCache = require('node-cache');

const isProduction = process.env.NODE_ENV === 'production';

if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
  console.error('Missing required environment variables: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY');
  process.exit(1);
}

let AUTH_SECRET = process.env.AUTH_SECRET;
if (!AUTH_SECRET) {
  AUTH_SECRET = crypto.randomBytes(32).toString('hex');
  console.warn('WARNING: AUTH_SECRET is not set. Using a temporary random secret; sessions will reset on restart.');
}
const TOKEN_TTL_SECONDS = 24 * 60 * 60;

function signAuthToken(user) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    staffId: user.staff_id,
    role: user.role,
    name: user.name,
    branch: user.branch || '',
    iat: now,
    exp: now + TOKEN_TTL_SECONDS
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sigB64 = crypto.createHmac('sha256', AUTH_SECRET).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sigB64}`;
}

function verifyAuthToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  const expectedSig = crypto.createHmac('sha256', AUTH_SECRET).update(payloadB64).digest('base64url');
  const sigBuf = Buffer.from(sigB64);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (typeof payload.exp !== 'number' || payload.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    if (!payload.staffId || !payload.role) return null;
    return payload;
  } catch {
    return null;
  }
}

function requireAreaManager(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  const payload = verifyAuthToken(match[1]);
  if (!payload) {
    return res.status(401).json({ error: 'Invalid or expired session token' });
  }
  if (payload.role !== 'Area Manager') {
    return res.status(403).json({ error: 'Access denied. Area Managers only.' });
  }
  req.user = payload;
  next();
}

const loginAttempts = new Map();
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 20;

function checkLoginRateLimit(ip) {
  const now = Date.now();
  if (loginAttempts.size > 500) {
    for (const [k, v] of loginAttempts.entries()) {
      if (now > v.resetAt) loginAttempts.delete(k);
    }
  }
  const entry = loginAttempts.get(ip);
  if (!entry || now > entry.resetAt) return true;
  return entry.count < LOGIN_MAX_FAILURES;
}

function recordLoginFailure(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now > entry.resetAt) {
    loginAttempts.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

const cache = new NodeCache({ stdTTL: 15 });

const flushCache = () => cache.flushAll();

const activePromises = new Map();
async function coalesceRequest(key, fn) {
  if (activePromises.has(key)) {
    return activePromises.get(key);
  }
  const promise = fn().finally(() => activePromises.delete(key));
  activePromises.set(key, promise);
  return promise;
}

const cacheMiddleware = (duration = 15) => (req, res, next) => {
  if (req.method !== 'GET') return next();
  const key = req.originalUrl;
  const cachedResponse = cache.get(key);
  if (cachedResponse) {
    return res.json(cachedResponse);
  }
  const originalJson = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode >= 200 && res.statusCode < 300) {
      cache.set(key, body, duration);
    }
    return originalJson(body);
  };
  next();
};

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.use(compression());

const normalizeOrigin = (val) => String(val || '').trim().replace(/\/+$/, '');
const configuredOrigins = (process.env.ALLOWED_ORIGIN || '')
  .split(',')
  .map(normalizeOrigin)
  .filter(Boolean);
const allowVercelPreviews = process.env.ALLOW_VERCEL_PREVIEWS === 'true' || configuredOrigins.length === 0;

if (isProduction && configuredOrigins.length === 0) {
  console.warn('WARNING: ALLOWED_ORIGIN is not set. Temporarily allowing *.vercel.app origins. Set ALLOWED_ORIGIN in production to lock down CORS.');
}

const devOrigins = isProduction
  ? []
  : [
      'http://localhost:5173',
      'http://localhost:5174',
      'http://localhost:5175',
      'http://localhost:5176',
      'http://localhost:5177',
      'http://localhost:5178'
    ];
const allowedOrigins = new Set([...configuredOrigins, ...devOrigins]);

app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    const normalized = normalizeOrigin(origin);
    if (
      allowedOrigins.has(normalized) ||
      allowedOrigins.has('*') ||
      (allowVercelPreviews && /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(normalized))
    ) {
      return callback(null, true);
    }
    const corsError = new Error('Not allowed by CORS');
    corsError.status = 403;
    return callback(corsError);
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));
app.use(express.json({ limit: '1mb' }));

// Global cache invalidation on successful mutations
app.use((req, res, next) => {
  res.on('finish', () => {
    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method) && res.statusCode >= 200 && res.statusCode < 300) {
      flushCache();
    }
  });
  next();
});

const PORT = Number(process.env.PORT) || 5002;
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

app.get('/api/health', (req, res) => {
  res.json({
    status: 'OK',
    message: 'Area Manager Backend is running',
    uptime: Math.floor(process.uptime())
  });
});

// Strict Area Manager login
app.post('/api/login', async (req, res) => {
  const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
  if (!checkLoginRateLimit(clientIp)) {
    return res.status(429).json({ message: 'Too many failed login attempts. Please try again later.' });
  }

  const { staffId, password, role } = req.body || {};

  if (!staffId || !password) {
    return res.status(400).json({ message: 'Staff ID and password are required' });
  }

  if (role !== 'Area Manager') {
    return res.status(403).json({ message: 'Access denied. Area Managers only.' });
  }

  try {
    const cleanId = String(staffId || '').trim().toUpperCase();
    const cleanPassword = String(password || '').trim();

    const { data: user, error: dbError } = await supabase
      .from('staff')
      .select('staff_id, role, name, branch')
      .eq('staff_id', cleanId)
      .eq('password', cleanPassword)
      .eq('role', 'Area Manager')
      .single();

    if (dbError || !user) {
      recordLoginFailure(clientIp);
      const { data: anyUser } = await supabase
        .from('staff')
        .select('role, staff_id')
        .eq('staff_id', cleanId)
        .eq('password', cleanPassword)
        .single();

      if (anyUser) {
        console.log(`User ${cleanId} found with role ${anyUser.role}, expected Area Manager.`);
      }
      return res.status(401).json({ message: 'Invalid Area Manager credentials' });
    }

    loginAttempts.delete(clientIp);
    const token = signAuthToken(user);

    return res.status(200).json({
      message: 'Login successful',
      token,
      role: user.role,
      staffId: user.staff_id,
      name: user.name,
      branch: user.branch
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ message: 'Server error during login' });
  }
});

// Reusable helper to fetch all records across PostgREST 1000-row range limit
async function fetchAll(queryFn) {
  let allData = [];
  let offset = 0;
  const limit = 1000;
  let hasMore = true;

  while (hasMore) {
    const { data, error } = await queryFn().range(offset, offset + limit - 1);
    if (error) throw error;
    if (data && data.length > 0) {
      allData = allData.concat(data);
      offset += limit;
      if (data.length < limit) {
        hasMore = false;
      }
    } else {
      hasMore = false;
    }
  }
  return allData;
}

// Area Manager stats for dashboard & sidebar badges
app.get('/api/stats', requireAreaManager, cacheMiddleware(10), async (req, res) => {
  try {
    const data = await coalesceRequest('area_manager_stats', async () => {
      const startOfMonth = new Date();
      startOfMonth.setDate(1);
      startOfMonth.setHours(0, 0, 0, 0);

      const [allLoans, pdData, allSchedules] = await Promise.all([
        fetchAll(() =>
          supabase.from('loans').select('center_id, member_id, status, amount_sanctioned, credited_at, disbursement_app_status')
        ),
        fetchAll(() =>
          supabase.from('pd_verifications').select('member_id').or('status.ilike.APPROVED,status.ilike.VERIFIED,pd_verified.eq.true')
        ),
        fetchAll(() =>
          supabase.from('collection_schedules').select('center_id')
        )
      ]);

      const creditedLoans = allLoans.filter(l =>
        ['CREDITED', 'DISBURSED', 'COMPLETED', 'ARCHIVED', 'CLOSED'].includes(l.status) &&
        l.credited_at >= startOfMonth.toISOString()
      );
      const pendingLoans = allLoans.filter(l =>
        l.disbursement_app_status === 'READY' &&
        !['CREDITED', 'DISBURSED', 'COMPLETED', 'CLOSED'].includes(l.status)
      );
      const readyForPdLoansRaw = allLoans.filter(l => l.status === 'READY FOR PD' || l.status === 'VERIFIED');
      const psLoans = allLoans.filter(l => l.status === 'APPROVED');
      const sanctionedLoans = allLoans.filter(l => l.status === 'SANCTIONED');
      const crLoans = allLoans.filter(l => l.status === 'CREDITED');

      const totalCredited = creditedLoans.reduce((sum, l) => sum + (Number(l.amount_sanctioned) || 0), 0);
      const pendingDisbursement = pendingLoans.reduce((sum, l) => sum + (Number(l.amount_sanctioned) || 0), 0);

      const approvedMemberIds = new Set(pdData.map(pd => String(pd.member_id)).filter(Boolean));
      const readyLoans = readyForPdLoansRaw.filter(l => approvedMemberIds.has(String(l.member_id)) || l.status === 'VERIFIED');
      const memberCount = psLoans.length + readyLoans.length;

      const pendingSanctionCenters = [...new Set([
        ...psLoans.map(l => l.center_id),
        ...readyLoans.map(l => l.center_id)
      ].filter(Boolean))].length;

      const waitingCreditCount = [...new Set(sanctionedLoans.map(l => l.center_id).filter(Boolean))].length;

      const scheduledCenterIds = new Set(allSchedules.map(s => s.center_id).filter(Boolean));
      const pendingScheduleCenters = [...new Set(crLoans.map(l => l.center_id).filter(Boolean))]
        .filter(id => !scheduledCenterIds.has(id)).length;

      return {
        totalDisbursed: totalCredited,
        pendingDisbursement,
        totalApprovedMembers: memberCount || 0,
        pendingSanctionCount: pendingSanctionCenters,
        waitingCreditCount,
        pendingScheduleCount: pendingScheduleCenters
      };
    });

    res.json(data);
  } catch (error) {
    console.error('Stats error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Profile lookup
app.get('/api/profile/:staffId', requireAreaManager, async (req, res) => {
  try {
    const { data: user, error } = await supabase
      .from('staff')
      .select('name, staff_id, role, branch')
      .ilike('staff_id', req.params.staffId)
      .single();

    if (error) throw error;
    res.json(user);
  } catch (error) {
    res.status(404).json({ message: 'Profile not found' });
  }
});

// Fetch centers with active loan activity for Amount Approval & Schedule Date
app.get('/api/centers', requireAreaManager, cacheMiddleware(10), async (req, res) => {
  try {
    const data = await coalesceRequest('area_manager_centers', async () => {
      const [pdData, regularLoans, readyLoansRaw, staffData, allMembers, allCenters] = await Promise.all([
        fetchAll(() =>
          supabase
            .from('pd_verifications')
            .select('member_id')
            .or('status.ilike.APPROVED,status.ilike.VERIFIED,pd_verified.eq.true')
        ),
        fetchAll(() =>
          supabase
            .from('loans')
            .select('center_id, status, amount_sanctioned, member_id, disbursement_app_status')
            .in('status', ['APPROVED', 'SANCTIONED', 'CREDITED', 'DISBURSED'])
        ),
        fetchAll(() =>
          supabase
            .from('loans')
            .select('center_id, status, amount_sanctioned, member_id, disbursement_app_status')
            .in('status', ['READY FOR PD', 'VERIFIED'])
        ),
        supabase
          .from('staff')
          .select('staff_id, branch'),
        fetchAll(() =>
          supabase
            .from('members')
            .select('id, center_id')
        ),
        supabase
          .from('centers')
          .select('*')
      ]);

      if (staffData.error) throw staffData.error;
      if (allCenters.error) throw allCenters.error;

      const approvedMemberSet = new Set((pdData || []).map(pd => String(pd.member_id)).filter(Boolean));
      const activeLoans = [...(regularLoans || []), ...(readyLoansRaw || [])];

      if (activeLoans.length === 0) return [];

      const readyCenterIds = new Set(activeLoans.map(l => String(l.center_id)).filter(Boolean));
      const centers = (allCenters.data || []).filter(c => readyCenterIds.has(String(c.id)));
      centers.sort((a, b) => (a.name || '').localeCompare(b.name || ''));

      const branchMap = {};
      (staffData.data || []).forEach(s => {
        if (s.staff_id) branchMap[s.staff_id] = s.branch;
      });

      return centers.map(c => {
        const centerLoans = activeLoans.filter(l => String(l.center_id) === String(c.id));
        const centerMembers = (allMembers || []).filter(m => String(m.center_id) === String(c.id));

        const loansMembers = [...new Set(centerLoans.map(l => String(l.member_id)))];
        const approvedLoansMembers = loansMembers.filter(mId => approvedMemberSet.has(mId));
        const isPDComplete = loansMembers.length > 0 && approvedLoansMembers.length === loansMembers.length;

        const isReadyForPd = centerLoans.some(l => l.status === 'READY FOR PD' || l.status === 'VERIFIED');
        const isApproved = centerLoans.some(l => l.status === 'APPROVED');
        const isSanctioned = centerLoans.some(l => l.status === 'SANCTIONED');

        const hasCredited = centerLoans.some(l => l.status === 'CREDITED');
        const allProcessed = centerLoans.length > 0 && centerLoans.every(l =>
          ['CREDITED', 'DISBURSED'].includes(l.status)
        );
        const isCredited = allProcessed && hasCredited;

        const stage = isReadyForPd
          ? 'PD'
          : isApproved
          ? 'APPROVAL'
          : isSanctioned
          ? 'DISBURSEMENT'
          : isCredited
          ? 'READY_TO_SCHEDULE'
          : 'PENDING';

        const relevantLoans = isCredited
          ? centerLoans.filter(l => l.status === 'CREDITED')
          : centerLoans;
        const totalAmount = relevantLoans.reduce((sum, l) => sum + (Number(l.amount_sanctioned || 0)), 0);

        return {
          ...c,
          branch: branchMap[c.staff_id] || 'N/A',
          amount: totalAmount,
          canSanction: isPDComplete && (isApproved || isReadyForPd),
          canSchedule: isCredited,
          isWaitingCredit: isSanctioned && !isCredited,
          membersCount: centerLoans.length,
          totalMembersInGroup: centerMembers.length,
          approvedMembersCount: approvedLoansMembers.length,
          isPDComplete,
          stage
        };
      });
    });

    res.json(data);
  } catch (error) {
    console.error('Centers fetch error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Track all sanctioned/pending-sanction/credited centers and disbursement status
app.get('/api/loans/track-disbursement', requireAreaManager, cacheMiddleware(10), async (req, res) => {
  try {
    const [pdData, data] = await Promise.all([
      fetchAll(() =>
        supabase
          .from('pd_verifications')
          .select('member_id')
          .or('status.ilike.APPROVED,status.ilike.VERIFIED,pd_verified.eq.true')
      ),
      fetchAll(() =>
        supabase
          .from('loans')
          .select('center_id, status, amount_sanctioned, member_id, scheme_name, disbursement_app_status')
          .in('status', ['APPROVED', 'READY FOR PD', 'VERIFIED', 'SANCTIONED', 'CREDITED'])
      )
    ]);
    const approvedMemberIds = new Set((pdData || []).map(pd => String(pd.member_id)).filter(Boolean));

    const filteredLoans = (data || []).filter(l => {
      if (l.status === 'READY FOR PD') {
        return approvedMemberIds.has(String(l.member_id));
      }
      return true;
    });

    const centerGroups = filteredLoans.reduce((acc, l) => {
      const cid = l.center_id;
      if (!cid) return acc;

      if (!acc[cid]) {
        acc[cid] = {
          centerId: cid,
          totalAmount: 0,
          status: 'Stored',
          members: 0,
          scheme: l.scheme_name || 'N/A',
          dbStatus: l.disbursement_app_status
        };
      }
      acc[cid].members += 1;

      let currentStatus = 'Stored';
      if (l.status === 'APPROVED' || l.status === 'READY FOR PD' || l.status === 'VERIFIED') {
        currentStatus = 'Pending Sanction';
      } else if (l.status === 'DISBURSED') {
        currentStatus = 'Active & Scheduled';
      } else if (l.status === 'CREDITED') {
        currentStatus = 'Credited';
      } else if (l.disbursement_app_status === 'READY') {
        currentStatus = 'Sent (Waiting Credit)';
      } else {
        currentStatus = 'Stored';
      }

      const statusPriority = {
        'Pending Sanction': 4,
        'Stored': 3,
        'Sent (Waiting Credit)': 2,
        'Credited': 1,
        'Active & Scheduled': 0
      };

      if (!acc[cid].currentStatusPriority || statusPriority[currentStatus] > acc[cid].currentStatusPriority) {
        acc[cid].status = currentStatus;
        acc[cid].currentStatusPriority = statusPriority[currentStatus];
      }

      acc[cid].totalAmount += (Number(l.amount_sanctioned) || 0);

      if (acc[cid].status === 'Pending Sanction') {
        acc[cid].scheme = 'Waiting Sanction';
      } else if (l.scheme_name) {
        acc[cid].scheme = l.scheme_name;
      }

      return acc;
    }, {});

    if (Object.keys(centerGroups).length === 0) {
      return res.json([]);
    }

    const [{ data: centerDetails }, { data: staffList }] = await Promise.all([
      supabase.from('centers').select('id, name, staff_id').in('id', Object.keys(centerGroups)),
      supabase.from('staff').select('staff_id, branch')
    ]);

    const staffBranchMap = {};
    (staffList || []).forEach(s => { staffBranchMap[s.staff_id] = s.branch; });

    const result = Object.values(centerGroups).map(g => {
      const center = centerDetails?.find(cn => String(cn.id) === String(g.centerId));
      return {
        ...g,
        centerName: center?.name || 'Unknown',
        branch: staffBranchMap[center?.staff_id] || 'N/A'
      };
    });

    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Fetch PD-approved members for a specific center
app.get('/api/centers/:id/members', requireAreaManager, async (req, res) => {
  const { id } = req.params;
  try {
    const { data: allPDs, error: pdError } = await supabase
      .from('pd_verifications')
      .select('*')
      .eq('center_id', id);

    if (pdError) throw pdError;

    const approvedPDs = (allPDs || []).filter(pd => {
      const status = String(pd.status || '').toUpperCase();
      const verified = String(pd.pd_verified).toLowerCase();
      return status === 'APPROVED' || status === 'VERIFIED' || verified === 'true';
    });

    const approvedMemberIds = approvedPDs.map(pd => Number(pd.member_id)).filter(Boolean);
    if (approvedMemberIds.length === 0) return res.json([]);

    const { data: members, error: memError } = await supabase
      .from('members')
      .select('id, name, member_no')
      .in('id', approvedMemberIds);

    if (memError) throw memError;
    res.json(members || []);
  } catch (error) {
    console.error('Fetch center members error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Sanction all loans in a center (Amount Approval)
app.post('/api/centers/:id/sanction', requireAreaManager, async (req, res) => {
  const { id } = req.params;
  const { amountSanctioned, schemeName, isSavingPlan, stpAmount, savingPerWeek } = req.body || {};
  const parsedAmount = Number(amountSanctioned);
  if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
    return res.status(400).json({ error: 'A valid positive loan amount is required.' });
  }
  const actorStaffId = req.user.staffId || 'Area Manager';
  try {
    const [{ data: alreadyApprovedLoans, error: err1 }, { data: readyAndVerifiedLoans, error: err2 }] = await Promise.all([
      supabase.from('loans').select('id').eq('center_id', id).eq('status', 'APPROVED'),
      supabase.from('loans').select('id').eq('center_id', id).in('status', ['READY FOR PD', 'VERIFIED'])
    ]);
    if (err1) throw err1;
    if (err2) throw err2;

    const seen = new Set();
    const approvedLoans = [...(alreadyApprovedLoans || []), ...(readyAndVerifiedLoans || [])].filter(l => {
      if (seen.has(l.id)) return false;
      seen.add(l.id);
      return true;
    });

    if (approvedLoans.length === 0) {
      return res.status(404).json({ error: 'No PD-Approved loans found for this center. Loans must be in APPROVED, VERIFIED, or READY FOR PD status.' });
    }

    const loanIds = approvedLoans.map(l => l.id);
    const isSaving = Boolean(isSavingPlan) || String(schemeName || '').toLowerCase().includes('saving');
    const resolvedStp = isSaving ? (stpAmount !== undefined && stpAmount !== '' ? Number(stpAmount) : 150) : 0;
    const resolvedSavingPerWeek = isSaving ? (savingPerWeek !== undefined && savingPerWeek !== '' ? Number(savingPerWeek) : 100) : 0;
    if (!Number.isFinite(resolvedStp) || resolvedStp < 0) {
      return res.status(400).json({ error: 'STP amount must be a valid non-negative number.' });
    }
    if (!Number.isFinite(resolvedSavingPerWeek) || resolvedSavingPerWeek < 0) {
      return res.status(400).json({ error: 'Weekly saving amount must be a valid non-negative number.' });
    }

    const baseUpdate = {
      status: 'SANCTIONED',
      amount_sanctioned: parsedAmount,
      scheme_name: schemeName,
      sanctioned_at: new Date().toISOString(),
      disbursement_app_status: 'STORED'
    };

    let { data, error } = await supabase
      .from('loans')
      .update({
        ...baseUpdate,
        is_saving_plan: isSaving,
        stp_amount: resolvedStp,
        saving_per_week: resolvedSavingPerWeek,
        total_saving: 0
      })
      .in('id', loanIds)
      .select();

    if (error && /column|schema cache/i.test(error.message || '')) {
      console.warn('Saving columns missing in loans table, falling back to base sanction update:', error.message);
      const fallbackRes = await supabase
        .from('loans')
        .update(baseUpdate)
        .in('id', loanIds)
        .select();
      data = fallbackRes.data;
      error = fallbackRes.error;
    }

    if (error) throw error;

    if (isSaving && resolvedStp > 0 && Array.isArray(data) && data.length > 0) {
      try {
        const stpRows = data.map(l => ({
          loan_id: l.id,
          member_id: l.member_id || null,
          member_name: l.member_name || l.person_name || 'Unknown',
          center_id: l.center_id || Number(id),
          center_name: l.center_name || null,
          transaction_type: 'STP',
          amount: resolvedStp,
          notes: `Initial STP deduction on ${schemeName}`,
          created_by: actorStaffId
        }));
        const { error: stpErr } = await supabase.from('member_savings').insert(stpRows);
        if (stpErr) console.warn('Could not insert STP into member_savings:', stpErr.message);
      } catch (stpEx) {
        console.warn('STP ledger insert skipped:', stpEx.message);
      }
    }

    flushCache();
    res.json({ message: `Successfully sanctioned ${data.length} loans. Stored in Supabase.`, count: data.length });
  } catch (error) {
    console.error('Bulk sanction error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Send a sanctioned center to the disbursement app
app.post('/api/centers/:id/send-to-disbursement', requireAreaManager, async (req, res) => {
  const { id } = req.params;
  try {
    const { data, error } = await supabase
      .from('loans')
      .update({ disbursement_app_status: 'READY' })
      .eq('center_id', id)
      .eq('status', 'SANCTIONED')
      .select('id');

    if (error) throw error;
    if (!data || data.length === 0) {
      return res.status(404).json({ error: 'No sanctioned loans found for this center.' });
    }
    flushCache();
    res.json({ message: 'Scheme sent to Disbursement app successfully', count: data.length });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Update center meeting day
app.put('/api/centers/:id', requireAreaManager, async (req, res) => {
  const { id } = req.params;
  const { meeting_day } = req.body || {};
  const validDays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  if (!validDays.includes(meeting_day)) {
    return res.status(400).json({ error: 'Invalid meeting_day.' });
  }
  try {
    const { data, error } = await supabase
      .from('centers')
      .update({ meeting_day })
      .eq('id', id)
      .select()
      .single();

    if (error) throw error;
    flushCache();
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

const GOVT_HOLIDAYS_2026 = [
  '2026-01-01',
  '2026-01-15',
  '2026-01-16',
  '2026-01-17',
  '2026-01-26',
  '2026-02-01',
  '2026-03-19',
  '2026-03-21',
  '2026-03-31',
  '2026-04-03',
  '2026-04-14',
  '2026-05-01',
  '2026-05-28',
  '2026-06-26',
  '2026-08-15',
  '2026-08-26',
  '2026-09-04',
  '2026-09-14',
  '2026-10-02',
  '2026-10-18',
  '2026-10-19',
  '2026-11-08',
  '2026-12-25'
];

// Create a new collection schedule (Supports Multi-Week Plans & Saving Schemes)
app.post('/api/schedules', requireAreaManager, async (req, res) => {
  const { centerId, centerName, scheduledDate } = req.body || {};

  const parsedCenterId = Number(centerId);
  if (!centerId || !Number.isFinite(parsedCenterId)) {
    return res.status(400).json({ error: 'Valid centerId is required.' });
  }
  const dateMatch = String(scheduledDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!dateMatch) {
    return res.status(400).json({ error: 'scheduledDate must be in YYYY-MM-DD format.' });
  }
  const [, yearStr, monthStr, dayStr] = dateMatch;
  const startUtc = new Date(Date.UTC(Number(yearStr), Number(monthStr) - 1, Number(dayStr)));
  if (
    startUtc.getUTCFullYear() !== Number(yearStr) ||
    startUtc.getUTCMonth() !== Number(monthStr) - 1 ||
    startUtc.getUTCDate() !== Number(dayStr)
  ) {
    return res.status(400).json({ error: 'scheduledDate is not a valid calendar date.' });
  }

  const loanPlans = {
    "10000": {
      name: "₹10,000 (12-Week Plan)",
      weeks: 12,
      amounts: [1100, 1100, 1100, 1100, 1080, 1080, 1080, 1080, 1070, 1070, 1070, 1070]
    },
    "11000": {
      name: "₹11,000 (15-Week Plan)",
      weeks: 15,
      amounts: [1050, 1050, 1050, 1050, 1020, 1020, 1020, 1020, 960, 960, 960, 960, 940, 940, 940]
    },
    "12000": {
      name: "₹12,000 (16-Week Plan)",
      weeks: 16,
      amounts: [1050, 1050, 1050, 1050, 1020, 1020, 1020, 1020, 980, 980, 980, 980, 950, 950, 950, 950]
    },
    "13000": {
      name: "₹13,000 (18-Week Plan)",
      weeks: 18,
      amounts: [1050, 1050, 1050, 1050, 1020, 1020, 1020, 1020, 990, 990, 990, 990, 970, 970, 970, 970, 940, 940]
    },
    "15000": {
      name: "₹15,000 (22-Week Plan)",
      weeks: 22,
      amounts: [1000, 1000, 1000, 1000, 980, 980, 980, 980, 960, 960, 960, 960, 940, 940, 940, 940, 920, 920, 920, 920, 900, 900]
    }
  };

  const savingPlans = {
    "10000": {
      name: "₹10,000 (Saving)",
      weeks: 15,
      emiPerWeek: 890,
      savingPerWeek: 100,
      amounts: Array(15).fill(990)
    },
    "13000": {
      name: "₹13,000 (Saving)",
      weeks: 20,
      emiPerWeek: 890,
      savingPerWeek: 100,
      amounts: Array(20).fill(990)
    },
    "15000": {
      name: "₹15,000 (Saving)",
      weeks: 25,
      emiPerWeek: 890,
      savingPerWeek: 100,
      amounts: Array(25).fill(990)
    }
  };

  try {
    let dbHolidays = [];
    try {
      const { data: hData, error: hError } = await supabase.from('holidays').select('holiday_date');
      if (!hError && hData) dbHolidays = hData.map(h => h.holiday_date);
    } catch (hErr) {
      console.warn('Could not fetch custom holidays from DB, using fallback list:', hErr.message);
    }

    const isHoliday = (dateStr) => GOVT_HOLIDAYS_2026.includes(dateStr) || dbHolidays.includes(dateStr);
    const weekdaysArr = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

    const getAdjustedDate = (baseDateUtc) => {
      const tempDate = new Date(baseDateUtc.getTime());
      for (let guard = 0; guard < 31; guard++) {
        const year = tempDate.getUTCFullYear();
        const month = String(tempDate.getUTCMonth() + 1).padStart(2, '0');
        const day = String(tempDate.getUTCDate()).padStart(2, '0');
        const dateStr = `${year}-${month}-${day}`;
        const dayOfWeek = tempDate.getUTCDay();

        if (dayOfWeek === 0 || isHoliday(dateStr)) {
          tempDate.setUTCDate(tempDate.getUTCDate() - 1);
        } else {
          return { dateStr, dayName: weekdaysArr[dayOfWeek] };
        }
      }
      const year = tempDate.getUTCFullYear();
      const month = String(tempDate.getUTCMonth() + 1).padStart(2, '0');
      const day = String(tempDate.getUTCDate()).padStart(2, '0');
      return { dateStr: `${year}-${month}-${day}`, dayName: weekdaysArr[tempDate.getUTCDay()] };
    };

    let { data: loansToActivate, error: loanFetchError } = await supabase
      .from('loans')
      .select('id, member_id, member_name, amount_sanctioned, scheme_name, is_saving_plan, saving_per_week')
      .eq('center_id', parsedCenterId)
      .eq('status', 'CREDITED');

    if (loanFetchError && /column|schema cache/i.test(loanFetchError.message || '')) {
      const fallbackLoansRes = await supabase
        .from('loans')
        .select('id, member_id, member_name, amount_sanctioned, scheme_name')
        .eq('center_id', parsedCenterId)
        .eq('status', 'CREDITED');
      loansToActivate = fallbackLoansRes.data;
      loanFetchError = fallbackLoansRes.error;
    }

    if (loanFetchError) throw loanFetchError;

    if (!loansToActivate || loansToActivate.length === 0) {
      return res.status(404).json({ error: 'No CREDITED loans found for this center to schedule.' });
    }

    const centerMeetingDay = weekdaysArr[startUtc.getUTCDay()];
    const fullRows = [];
    const baseRows = [];

    for (const loan of loansToActivate) {
      const memberAmount = Number(loan.amount_sanctioned) || 10000;
      const isSavingLoan = Boolean(loan.is_saving_plan) || String(loan.scheme_name || '').toLowerCase().includes('saving');

      let memberPlan;
      let multiplier = 1;
      let iterations = 12;
      let weeklySaving = 0;

      if (isSavingLoan) {
        const is15k = memberAmount === 15000 || String(loan.scheme_name || '').includes('15000') || String(loan.scheme_name || '').includes('15,000');
        const is13k = memberAmount === 13000 || String(loan.scheme_name || '').includes('13000') || String(loan.scheme_name || '').includes('13,000');
        memberPlan = is15k ? savingPlans["15000"] : is13k ? savingPlans["13000"] : savingPlans["10000"];
        iterations = memberPlan.weeks;
        multiplier = 1;
        weeklySaving = Number(loan.saving_per_week) || memberPlan.savingPerWeek;
      } else if (loanPlans[String(memberAmount)]) {
        memberPlan = loanPlans[String(memberAmount)];
        iterations = memberPlan.weeks;
        multiplier = 1;
      } else {
        memberPlan = loanPlans["10000"];
        iterations = 12;
        multiplier = memberAmount / 10000;
      }

      for (let i = 0; i < iterations; i++) {
        const baseDate = new Date(startUtc.getTime());
        baseDate.setUTCDate(baseDate.getUTCDate() + (i * 7));

        const adjusted = getAdjustedDate(baseDate);
        const currentAmount = memberPlan.amounts[i] * multiplier;
        const currentSaving = isSavingLoan ? weeklySaving : 0;
        const currentEmi = isSavingLoan ? Math.max(0, currentAmount - currentSaving) : currentAmount;

        const baseRow = {
          center_id: parsedCenterId,
          center_name: centerName || 'Unknown',
          loan_id: loan.id,
          member_id: loan.member_id || loan.id,
          member_name: loan.member_name,
          week_number: i + 1,
          scheduled_date: adjusted.dateStr,
          scheduled_day: adjusted.dayName,
          amount: currentAmount,
          status: 'Approved'
        };

        baseRows.push(baseRow);
        fullRows.push({
          ...baseRow,
          emi_amount: currentEmi,
          saving_amount: currentSaving,
          plan_name: memberPlan.name
        });
      }
    }

    const results = [];
    const errors = [];
    const BATCH_SIZE = 100;
    let supportsScheduleSavingCols = true;

    for (let offset = 0; offset < baseRows.length; offset += BATCH_SIZE) {
      let insertRes;
      if (supportsScheduleSavingCols) {
        insertRes = await supabase
          .from('collection_schedules')
          .insert(fullRows.slice(offset, offset + BATCH_SIZE))
          .select();

        if (insertRes.error && /column|schema cache/i.test(insertRes.error.message || '')) {
          supportsScheduleSavingCols = false;
          insertRes = await supabase
            .from('collection_schedules')
            .insert(baseRows.slice(offset, offset + BATCH_SIZE))
            .select();
        }
      } else {
        insertRes = await supabase
          .from('collection_schedules')
          .insert(baseRows.slice(offset, offset + BATCH_SIZE))
          .select();
      }

      if (insertRes.error) {
        console.error('Batch insert error:', insertRes.error);
        errors.push(insertRes.error.message);
      } else if (Array.isArray(insertRes.data)) {
        results.push(...insertRes.data);
      }
    }

    if (results.length === 0 && errors.length > 0) {
      return res.status(500).json({ error: errors[0], errors });
    }

    const loanIds = loansToActivate.map(l => l.id);
    const [{ error: activeError }, { error: centerError }] = await Promise.all([
      supabase.from('loans').update({ status: 'DISBURSED' }).in('id', loanIds),
      supabase.from('centers').update({ meeting_day: centerMeetingDay }).eq('id', parsedCenterId)
    ]);
    if (activeError) {
      console.error('Activation error during scheduling:', activeError);
      errors.push(`Loan activation failed: ${activeError.message}`);
    }
    if (centerError) {
      console.error('Meeting day update error during scheduling:', centerError);
      errors.push(`Center meeting day update failed: ${centerError.message}`);
    }

    flushCache();
    res.json({
      message: `Center Activated! Generated ${results.length} member-level schedules for ${centerMeetingDay}s.`,
      count: results.length,
      errors: errors.length > 0 ? errors : null
    });
  } catch (error) {
    console.error('SCHEDULE CREATE CRITICAL ERROR:', error);
    res.status(500).json({ error: error.message });
  }
});

// 404 handler for unknown API routes
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API route not found' });
});

// Global error handler (returns clean JSON for CORS / malformed JSON / server errors)
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON request body' });
  }
  const status = err && Number.isInteger(err.status) ? err.status : 500;
  if (status >= 500) {
    console.error('Unhandled server error:', err);
  }
  res.status(status).json({
    error: status >= 500 && isProduction ? 'Internal server error' : (err?.message || 'Request failed')
  });
});

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`Area Manager Backend running on port ${PORT}`);
});

const shutdown = (signal) => {
  console.log(`Received ${signal}. Shutting down gracefully...`);
  server.close(() => {
    cache.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

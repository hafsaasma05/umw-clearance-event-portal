const express = require('express');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cors = require('cors');
const crypto = require('crypto');
require('dotenv').config();

const app = express();
app.use(cors());
app.use(express.json());

const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'umw_portal_db',
  waitForConnections: true,
  connectionLimit: 10
});

const JWT_SECRET = process.env.JWT_SECRET || 'umw_secret_key_2026';

function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) {
    return res.status(401).json({ error: 'Authorization token required' });
  }
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Access forbidden for your role' });
    }
    next();
  };
}

async function refreshFinalClearance(studentId) {
  const [rows] = await pool.query(
    `SELECT d.is_mandatory, cr.status, cr.due_amount
     FROM clearance_records cr
     JOIN departments d ON cr.department_id = d.id
     WHERE cr.student_id = ?`,
    [studentId]
  );

  const mandatoryRecords = rows.filter(r => r.is_mandatory === 1);
  const allCleared =
    mandatoryRecords.length > 0 &&
    mandatoryRecords.every(r => r.status === 'APPROVED' && Number(r.due_amount) <= 0);

  const finalStatus = allCleared ? 'COMPLETED' : 'PENDING';
  await pool.query('UPDATE users SET final_clearance = ? WHERE id = ?', [finalStatus, studentId]);
  return finalStatus;
}

app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, message: 'UMW Portal backend & MySQL connected' });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/auth/register', async (req, res) => {
  try {
    const { full_name, roll_or_email, password, role, department_name } = req.body;
    if (!full_name || !roll_or_email || !password) {
      return res.status(400).json({ error: 'Name, roll/email, and password are required' });
    }
    const allowedRoles = ['student', 'clearance_admin', 'society_admin', 'super_admin'];
    const safeRole = allowedRoles.includes(role) ? role : 'student';

    const password_hash = await bcrypt.hash(password, 10);
    const [result] = await pool.query(
      'INSERT INTO users (full_name, roll_or_email, password_hash, role, department_name) VALUES (?, ?, ?, ?, ?)',
      [full_name, roll_or_email, password_hash, safeRole, department_name || null]
    );

    if (safeRole === 'student') {
      const [depts] = await pool.query('SELECT id FROM departments');
      for (const d of depts) {
        await pool.query(
          'INSERT INTO clearance_records (student_id, department_id, due_amount, status) VALUES (?, ?, 0.00, "PENDING")',
          [result.insertId, d.id]
        );
      }
    }

    res.status(201).json({ message: 'User registered successfully', userId: result.insertId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { roll_or_email, password } = req.body;
    const [rows] = await pool.query('SELECT * FROM users WHERE roll_or_email = ?', [roll_or_email]);
    if (rows.length === 0) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    const user = rows[0];
    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = jwt.sign(
      { id: user.id, role: user.role, roll_or_email: user.roll_or_email },
      JWT_SECRET,
      { expiresIn: '24h' }
    );

    res.json({
      token,
      user: {
        id: user.id,
        full_name: user.full_name,
        roll_or_email: user.roll_or_email,
        role: user.role,
        final_clearance: user.final_clearance
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/clearance/me', requireAuth, async (req, res) => {
  try {
    const final_clearance = await refreshFinalClearance(req.user.id);
    const [records] = await pool.query(
      `SELECT cr.id, cr.department_id, d.name AS department_name, cr.due_amount, cr.receipt_path, cr.status, cr.remarks, cr.updated_at
       FROM clearance_records cr
       JOIN departments d ON cr.department_id = d.id
       WHERE cr.student_id = ?
       ORDER BY d.id ASC`,
      [req.user.id]
    );
    res.json({ final_clearance, records });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/clearance/:id/receipt', requireAuth, async (req, res) => {
  try {
    const recordId = req.params.id;
    const { receipt_ref } = req.body;
    const [rows] = await pool.query(
      'SELECT * FROM clearance_records WHERE id = ? AND student_id = ?',
      [recordId, req.user.id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Clearance record not found' });
    }
    await pool.query(
      'UPDATE clearance_records SET receipt_path = ?, status = "PENDING" WHERE id = ?',
      [receipt_ref || 'Receipt submitted', recordId]
    );
    await refreshFinalClearance(req.user.id);
    res.json({ message: 'Receipt submitted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/clearance/all', requireAuth, requireRole('clearance_admin', 'super_admin'), async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT cr.id, cr.student_id, u.full_name AS student_name, u.roll_or_email,
              d.name AS department_name, cr.due_amount, cr.receipt_path, cr.status, cr.remarks
       FROM clearance_records cr
       JOIN users u ON cr.student_id = u.id
       JOIN departments d ON cr.department_id = d.id
       ORDER BY cr.id DESC`
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/clearance/:id/decision', requireAuth, requireRole('clearance_admin', 'super_admin'), async (req, res) => {
  try {
    const recordId = req.params.id;
    const { status, remarks, due_amount } = req.body;
    if (!['APPROVED', 'REJECTED', 'PENDING'].includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }
    const [rows] = await pool.query('SELECT * FROM clearance_records WHERE id = ?', [recordId]);
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Record not found' });
    }
    const current = rows[0];
    const nextDue = typeof due_amount === 'number' ? due_amount : current.due_amount;

    await pool.query(
      'UPDATE clearance_records SET status = ?, remarks = ?, due_amount = ? WHERE id = ?',
      [status, remarks || null, nextDue, recordId]
    );

    const final_clearance = await refreshFinalClearance(current.student_id);
    res.json({ message: 'Clearance updated', final_clearance });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/events', async (req, res) => {
  try {
    const [events] = await pool.query('SELECT * FROM events ORDER BY event_date ASC');
    res.json(events);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/events', requireAuth, requireRole('society_admin', 'super_admin'), async (req, res) => {
  try {
    const { title, description, venue, event_date, seat_limit, fee_amount } = req.body;
    if (!title || !venue || !event_date) {
      return res.status(400).json({ error: 'Title, venue, and event_date are required' });
    }
    const [result] = await pool.query(
      'INSERT INTO events (title, description, venue, event_date, seat_limit, fee_amount, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [title, description || '', venue, event_date, seat_limit || 100, fee_amount || 0, req.user.id]
    );
    res.status(201).json({ id: result.insertId, message: 'Event created' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/events/:id/pass', requireAuth, async (req, res) => {
  try {
    const eventId = req.params.id;
    const studentId = req.user.id;

    const [existing] = await pool.query(
      'SELECT * FROM event_passes WHERE event_id = ? AND student_id = ?',
      [eventId, studentId]
    );
    if (existing.length > 0) {
      return res.json({
        passId: existing[0].id,
        qr_hash: existing[0].qr_hash,
        attendance_status: existing[0].attendance_status
      });
    }

    const raw = `${studentId}-${eventId}-${Date.now()}-${JWT_SECRET}`;
    const qr_hash = crypto.createHash('sha256').update(raw).digest('hex');

    const [result] = await pool.query(
      'INSERT INTO event_passes (event_id, student_id, qr_hash) VALUES (?, ?, ?)',
      [eventId, studentId, qr_hash]
    );

    res.status(201).json({ passId: result.insertId, qr_hash, attendance_status: 'UNMARKED' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/passes/me', requireAuth, async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT ep.id, ep.event_id, e.title AS event_title, ep.qr_hash, ep.attendance_status, ep.checked_in_at
       FROM event_passes ep
       JOIN events e ON ep.event_id = e.id
       WHERE ep.student_id = ?
       ORDER BY ep.created_at DESC`,
      [req.user.id]
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/passes/verify', requireAuth, requireRole('society_admin', 'super_admin'), async (req, res) => {
  try {
    const { qr_hash } = req.body;
    if (!qr_hash) {
      return res.status(400).json({ error: 'qr_hash is required' });
    }
    const [rows] = await pool.query(
      `SELECT ep.*, u.full_name AS student_name
       FROM event_passes ep
       JOIN users u ON ep.student_id = u.id
       WHERE ep.qr_hash = ?`,
      [qr_hash]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Invalid event pass hash' });
    }

    await pool.query(
      'UPDATE event_passes SET attendance_status = "PRESENT", checked_in_at = NOW() WHERE id = ?',
      [rows[0].id]
    );

    res.json({
      message: 'Attendance marked PRESENT',
      student_name: rows[0].student_name,
      attendance_status: 'PRESENT'
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => console.log(`UMW Portal backend running on http://localhost:${PORT}`));
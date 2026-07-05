const path = require('path');
const fs = require('fs');
const express = require('express');
const session = require('express-session');
const bodyParser = require('body-parser');
const sqlite3 = require('sqlite3').verbose();
const { promisify } = require('util');

const ADMIN_CODE = 'admin1234';

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.static(path.join(__dirname, 'public')));
app.use(bodyParser.urlencoded({ extended: true }));
app.use(bodyParser.json());
app.use(session({
  secret: 'jamb-secret-key-2026',
  resave: false,
  saveUninitialized: true,
  cookie: { maxAge: 1000 * 60 * 60 }
}));

let db;

async function initDb() {
  const dbFile = path.join(__dirname, 'data.sqlite');
  db = new sqlite3.Database(dbFile);
  // promisify core methods we will use
  db.runAsync = promisify(db.run.bind(db));
  db.getAsync = promisify(db.get.bind(db));
  db.allAsync = promisify(db.all.bind(db));
  db.execAsync = promisify(db.exec.bind(db));

  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE COLLATE NOCASE,
      status TEXT DEFAULT 'Not Started',
      score INTEGER,
      logged_answers TEXT
    );
  `);

  await db.runAsync('DELETE FROM users WHERE name = ? COLLATE NOCASE', 'prevailer');

  const row = await db.getAsync('SELECT COUNT(*) as c FROM users');
  if (row && row.c === 0) {
    const names = [
      'Mac_destiny', 'umenna_benita', 'godswill_ohanele', 'celestina', 'franco duberico',
      'nessy_g', 'miracle_chinonso', 'nwafor_mmesoma', 'beulah', 'yagazie',
      'Opara_benita', 'david', 'Zaddy', 'Obinna_onyiyechi', 'Kiyo', 'Peace'
    ];
    for (const n of names) {
      try { await db.runAsync('INSERT INTO users (name) VALUES (?)', n); } catch(e) { /* ignore dupes */ }
    }
    console.log('Seeded roster');
  }
}

function sanitizeName(name) {
  if (!name) return '';
  return name.trim().toLowerCase();
}

function ensureNotCompleted(req, res, next) {
  if (req.user && req.user.status === 'Completed') {
    return res.status(403).json({ error: 'exam_completed' });
  }
  next();
}

// Helper to finalize exam for a user
function getPerformanceGrade(score) {
  if (score == null) return 'Not graded';
  const percent = (score / 400) * 100;
  if (percent >= 90) return 'A';
  if (percent >= 75) return 'B';
  if (percent >= 60) return 'C';
  if (percent >= 50) return 'D';
  return 'F';
}

// Compute per-subject correct counts from logged answers
function computeSubjectResults(logged) {
  const subjects = {
    english: { correct: 0, total: 15 },
    literature: { correct: 0, total: 12 },
    government: { correct: 0, total: 12 },
    crs: { correct: 0, total: 11 }
  };
  if (!logged || typeof logged !== 'object') return subjects;

  for (const subject of Object.keys(subjects)) {
    const answers = logged[subject] || {};
    for (const [key, value] of Object.entries(answers || {})) {
      if (!value || String(value).trim() === '') continue;
      const answer = String(value).trim().toUpperCase();
      // For CRS keys may already be in form 'crs_q40' while others are 'q1'..'q39'
      const lookupKey = key.startsWith('crs_') ? key : key;
      if (ANSWER_KEY[lookupKey] && answer === ANSWER_KEY[lookupKey]) {
        subjects[subject].correct += 1;
      }
    }
  }

  // compute percent and grade for each subject
  for (const subject of Object.keys(subjects)) {
    const s = subjects[subject];
    s.percent = s.total > 0 ? Math.round((s.correct / s.total) * 100) : 0;
    if (s.percent >= 90) s.grade = 'A';
    else if (s.percent >= 75) s.grade = 'B';
    else if (s.percent >= 60) s.grade = 'C';
    else if (s.percent >= 50) s.grade = 'D';
    else s.grade = 'F';
  }

  return subjects;
}

const ANSWER_KEY = {
  q1: 'C', q2: 'A', q3: 'C', q4: 'B', q5: 'B', q6: 'B', q7: 'B', q8: 'B', q9: 'C', q10: 'C', q11: 'B', q12: 'C', q13: 'B', q14: 'C', q15: 'C',
  q16: 'B', q17: 'B', q18: 'A', q19: 'C', q20: 'B', q21: 'B', q22: 'B', q23: 'C', q24: 'A', q25: 'B', q26: 'B', q27: 'C',
  q28: 'A', q29: 'B', q30: 'D', q31: 'C', q32: 'C', q33: 'C', q34: 'C', q35: 'B', q36: 'A', q37: 'B', q38: 'A', q39: 'C',
  crs_q40: 'C', crs_q41: 'B', crs_q42: 'C', crs_q43: 'C', crs_q44: 'B', crs_q45: 'A', crs_q46: 'C', crs_q47: 'B', crs_q48: 'A', crs_q49: 'C', crs_q50: 'B'
};

async function finalizeExam(req, userRow, reason) {
  if (!userRow) return;
  const sess = req.session;
  const logged = sess.logged_answers || {};
  const totalQuestions = 50;
  let correctCount = 0;

  for (const sectionAnswers of Object.values(logged)) {
    for (const [key, value] of Object.entries(sectionAnswers || {})) {
      if (!value || String(value).trim() === '') continue;
      const answer = String(value).trim().toUpperCase();
      if (ANSWER_KEY[key] && answer === ANSWER_KEY[key]) {
        correctCount += 1;
      }
    }
  }

  const score = Math.round((correctCount / totalQuestions) * 400);
  await db.runAsync('UPDATE users SET status = ?, score = ?, logged_answers = ? WHERE id = ?', 'Completed', score, JSON.stringify(logged), userRow.id);
  console.log('Finalized', userRow.name, 'score:', score, 'correctCount:', correctCount, 'reason:', reason);
}

// Middleware to load user
app.use(async (req, res, next) => {
  if (req.session && req.session.userId) {
    const u = await db.getAsync('SELECT * FROM users WHERE id = ?', req.session.userId);
    req.user = u;
  }
  next();
});

app.get('/', (req, res) => {
  res.render('login', { error: null });
});

app.post('/login', async (req, res) => {
  const raw = req.body.name || '';
  const sanitized = sanitizeName(raw);
  if (!sanitized) return res.render('login', { error: 'Enter a valid name.' });

  const user = await db.getAsync('SELECT * FROM users WHERE name = ? COLLATE NOCASE', raw);
  if (!user) {
    return res.render('login', { error: 'Access Denied: Your name is not registered on the exam roster. Please contact the Admin.' });
  }
  // check status
  if (user.status === 'Not Started') {
    await db.runAsync('UPDATE users SET status = ? WHERE id = ?', 'In Progress', user.id);
    req.session.userId = user.id;
    req.session.username = user.name;
    req.session.global_start_time = Date.now();
    req.session.subjects = {};
    req.session.logged_answers = {};
    req.session.subject_remaining = {};
    req.session.subject_start_times = {};
    req.session.active_subject = 'english';
    return res.redirect('/exam');
  }
  if (user.status === 'In Progress') {
    req.session.userId = user.id;
    req.session.username = user.name;
    req.session.global_start_time = req.session.global_start_time || Date.now();
    req.session.subjects = req.session.subjects || {};
    req.session.logged_answers = req.session.logged_answers || {};
    req.session.subject_remaining = req.session.subject_remaining || {};
    req.session.subject_start_times = req.session.subject_start_times || {};
    req.session.active_subject = req.session.active_subject || 'english';
    return res.redirect('/exam');
  }
  // Completed user should view history only
  req.session.userId = user.id;
  req.session.username = user.name;
  return res.redirect('/history');
});

app.get('/exam', (req, res) => {
  if (!req.session.userId) return res.redirect('/');
  if (req.user && req.user.status === 'Completed') {
    return res.redirect('/history');
  }
  res.render('exam', {
    username: req.session.username,
    global_start_time: req.session.global_start_time,
    subjects: req.session.subjects || {},
    active_subject: req.session.active_subject || 'english',
    userStatus: req.user ? req.user.status : 'Not Started'
  });
});

app.get('/history', async (req, res) => {
  if (!req.session.userId) return res.redirect('/');
  const userRow = await db.getAsync('SELECT * FROM users WHERE id = ?', req.session.userId);
  if (!userRow || userRow.status !== 'Completed') {
    return res.redirect('/exam');
  }
  let logged = {};
  try { logged = JSON.parse(userRow.logged_answers || '{}'); } catch (e) {}
  const grade = getPerformanceGrade(userRow.score);
  const subjectResults = computeSubjectResults(logged);
  res.render('history', { user: userRow, logged, grade, subjectResults });
});

// Endpoint to get time status (for sync)
app.get('/time-status', ensureNotCompleted, (req, res) => {
  if (!req.session.userId) return res.json({ error: 'not_logged_in' });
  const globalStart = req.session.global_start_time;
  const now = Date.now();
  const elapsed = Math.floor((now - globalStart) / 1000);
  const globalRemaining = Math.max(0, 20 * 60 - elapsed);
  req.session.subjects = req.session.subjects || {};
  req.session.subject_start_times = req.session.subject_start_times || {};
  req.session.subject_remaining = req.session.subject_remaining || {};

  const subjectList = ['english', 'literature', 'government', 'crs'];
  const subjects = {};
  subjectList.forEach(subject => {
    const status = req.session.subjects[subject] || 'Not Started';
    let remaining = 5 * 60;
    if (req.session.subject_start_times[subject]) {
      const elapsedSub = Math.floor((now - req.session.subject_start_times[subject]) / 1000);
      remaining = req.session.subject_remaining[subject] != null ? req.session.subject_remaining[subject] : 5 * 60;
      remaining = Math.max(0, remaining - elapsedSub);
      if (remaining === 0 && status !== 'Completed') {
        req.session.subjects[subject] = 'Completed';
        delete req.session.subject_start_times[subject];
        delete req.session.subject_remaining[subject];
      }
    } else if (req.session.subject_remaining[subject] != null) {
      remaining = req.session.subject_remaining[subject];
    }
    subjects[subject] = { status: req.session.subjects[subject] || 'Not Started', remaining };
  });

  res.json({ globalRemaining, subjects });
});

app.post('/subject/start/:subject', ensureNotCompleted, (req, res) => {
  if (!req.session.userId) return res.status(401).json({ error: 'not_logged_in' });
  const subject = req.params.subject;
  req.session.subject_start_times = req.session.subject_start_times || {};
  req.session.subject_remaining = req.session.subject_remaining || {};
  req.session.subjects = req.session.subjects || {};
  if (!req.session.subject_start_times[subject]) {
    const remaining = req.session.subject_remaining[subject] != null ? req.session.subject_remaining[subject] : 5 * 60;
    req.session.subject_remaining[subject] = remaining;
    req.session.subject_start_times[subject] = Date.now();
  }
  if (req.session.subjects[subject] !== 'Completed') {
    req.session.subjects[subject] = 'In Progress';
  }
  res.json({ ok: true });
});

app.post('/subject/pause/:subject', ensureNotCompleted, (req, res) => {
  if (!req.session.userId) return res.status(401).json({ error: 'not_logged_in' });
  const subject = req.params.subject;
  req.session.subject_start_times = req.session.subject_start_times || {};
  req.session.subject_remaining = req.session.subject_remaining || {};
  if (req.session.subject_start_times[subject]) {
    const now = Date.now();
    const elapsed = Math.floor((now - req.session.subject_start_times[subject]) / 1000);
    const remaining = Math.max(0, (req.session.subject_remaining[subject] != null ? req.session.subject_remaining[subject] : 5 * 60) - elapsed);
    req.session.subject_remaining[subject] = remaining;
    delete req.session.subject_start_times[subject];
  }
  res.json({ ok: true });
});

app.post('/submit/finish', ensureNotCompleted, async (req, res) => {
  if (!req.session.userId) return res.status(401).json({ error: 'not_logged_in' });
  const sess = req.session;
  sess.logged_answers = sess.logged_answers || {};

  const answers = req.body || {};
  Object.entries(answers).forEach(([key, value]) => {
    let subject = 'english';
    let field = key;
    if (key.startsWith('literature_')) {
      subject = 'literature';
      field = key.replace(/^literature_/, '');
    } else if (key.startsWith('government_')) {
      subject = 'government';
      field = key.replace(/^government_/, '');
    } else if (key.startsWith('crs_')) {
      subject = 'crs';
      field = key; // preserve crs_q40 style keys so answer key lookup works
    }
    sess.logged_answers[subject] = sess.logged_answers[subject] || {};
    sess.logged_answers[subject][field] = value;
  });

  const userRow = await db.getAsync('SELECT * FROM users WHERE id = ?', sess.userId);
  await finalizeExam(req, userRow, 'general submit');
  const refreshedUser = await db.getAsync('SELECT * FROM users WHERE id = ?', req.session.userId);
  const percent = refreshedUser.score != null ? Math.round((refreshedUser.score / 400) * 100) : null;
  res.json({ status: 'finished', redirect: '/student/review', score: refreshedUser.score, percent });
});

// Submit subject
app.post('/submit/:subject', ensureNotCompleted, async (req, res) => {
  if (!req.session.userId) return res.status(401).json({ error: 'not_logged_in' });
  const subject = req.params.subject;
  const sess = req.session;
  const now = Date.now();
  const globalStart = sess.global_start_time || now;
  if (now - globalStart > 20 * 60 * 1000) {
    const userRow = await db.getAsync('SELECT * FROM users WHERE id = ?', sess.userId);
    await finalizeExam(req, userRow, 'global timeout on submit');
    return res.json({ status: 'global_timeout' });
  }

  sess.subjects = sess.subjects || {};
  sess.subject_start_times = sess.subject_start_times || {};
  if (!sess.subject_start_times[subject]) {
    sess.subject_start_times[subject] = now;
  }

  const elapsedSub = Math.floor((now - sess.subject_start_times[subject]) / 1000);
  const remainingSub = Math.max(0, 5 * 60 - elapsedSub);
  if (remainingSub <= 0) {
    const userRow = await db.getAsync('SELECT * FROM users WHERE id = ?', sess.userId);
    await finalizeExam(req, userRow, 'section timeout');
    return res.json({ status: 'section_timeout' });
  }

  sess.logged_answers = sess.logged_answers || {};
  sess.logged_answers[subject] = {};
  Object.entries(req.body).forEach(([key, value]) => {
    let field = key;
    if (key.startsWith('literature_')) {
      field = key.replace(/^literature_/, '');
    } else if (key.startsWith('government_')) {
      field = key.replace(/^government_/, '');
    } else if (key.startsWith('crs_')) {
      field = key; // preserve CRS field names such as crs_q40
    }
    sess.logged_answers[subject][field] = value;
  });
  sess.subjects[subject] = 'Completed';

  const completedCount = Object.values(sess.subjects).filter(s => s === 'Completed').length;
  if (completedCount >= 4 || (now - globalStart > 20 * 60 * 1000)) {
    const userRow = await db.getAsync('SELECT * FROM users WHERE id = ?', sess.userId);
    await finalizeExam(req, userRow, 'all subjects complete');
    return res.json({ status: 'finished', redirect: '/student/review' });
  }

  res.json({ status: 'saved' });
});

// Anti-cheat trigger endpoint from client when focus lost >10s
app.post('/anticheat/terminate', async (req, res) => {
  if (!req.session.userId) return res.status(401).json({ error: 'not_logged_in' });
  const sess = req.session;

  const userRow = await db.getAsync('SELECT * FROM users WHERE id = ?', sess.userId);
  await finalizeExam(req, userRow, 'focus lost');
  res.json({ ok: true, message: 'Exam terminated and submitted automatically due to focus loss exceeding 10 seconds.' });
});

// Student review
app.get('/student/review', async (req, res) => {
  if (!req.session.userId) return res.redirect('/');
  const userRow = await db.getAsync('SELECT * FROM users WHERE id = ?', req.session.userId);
  if (!userRow || userRow.status !== 'Completed') {
    return res.redirect('/exam');
  }
  let logged = {};
  try { logged = JSON.parse(userRow.logged_answers || '{}'); } catch (e) {}
  const grade = getPerformanceGrade(userRow.score);
  const subjectResults = computeSubjectResults(logged);
  res.render('review', { user: userRow, logged, grade, subjectResults });
});

app.get('/admin/login', (req, res) => {
  res.render('admin-login', { error: null });
});

app.post('/admin/login', (req, res) => {
  const code = req.body.code || '';
  if (code !== ADMIN_CODE) {
    return res.render('admin-login', { error: 'Invalid admin key. Access denied.' });
  }
  req.session.adminCode = code;
  res.redirect('/admin/dashboard');
});

app.get('/admin/dashboard', async (req, res) => {
  const code = req.session.adminCode;
  if (code !== ADMIN_CODE) return res.redirect('/admin/login');
  // Order by score (non-null first, descending), then by name for tie-breaks
  const rows = await db.allAsync('SELECT * FROM users ORDER BY (score IS NULL) ASC, score DESC, name COLLATE NOCASE ASC');
  res.render('admin', { users: rows, adminCode: code, message: null });
});

app.get('/admin/download', async (req, res) => {
  const code = req.session.adminCode;
  if (code !== ADMIN_CODE) return res.redirect('/admin/login');

  // Order download the same as dashboard: scored users first by score desc, then by name
  const rows = await db.allAsync('SELECT id, name, status, score FROM users ORDER BY (score IS NULL) ASC, score DESC, name COLLATE NOCASE ASC');
  const csvLines = ['ID,Name,Status,Score'];
  rows.forEach(row => {
    const name = String(row.name || '').replace(/"/g, '""');
    const status = String(row.status || '').replace(/"/g, '""');
    const score = row.score == null ? '' : row.score;
    csvLines.push(`"${row.id}","${name}","${status}","${score}"`);
  });

  res.header('Content-Type', 'text/csv');
  res.header('Content-Disposition', 'attachment; filename="roster.csv"');
  res.send(csvLines.join('\n'));
});

app.get('/admin/roster', (req, res) => {
  return res.redirect('/admin/download');
});

app.get('/roster', (req, res) => {
  return res.redirect('/admin/download');
});

app.post('/admin/add', async (req, res) => {
  const code = req.session.adminCode;
  if (code !== ADMIN_CODE) return res.redirect('/admin/login');
  const name = req.body.name || '';
  if (!name.trim()) return res.redirect('/admin/dashboard');
  try {
    await db.runAsync('INSERT INTO users (name) VALUES (?)', name.trim());
  } catch (e) {
    console.error(e.message);
  }
  res.redirect('/admin/dashboard');
});

app.post('/admin/reset/:id', async (req, res) => {
  const code = req.session.adminCode;
  if (code !== ADMIN_CODE) return res.redirect('/admin/login');
  const id = req.params.id;
  await db.runAsync('UPDATE users SET status = ?, score = NULL, logged_answers = NULL WHERE id = ?', 'Not Started', id);
  res.redirect('/admin/dashboard');
});

app.post('/admin/rename/:id', async (req, res) => {
  const code = req.session.adminCode;
  if (code !== ADMIN_CODE) return res.redirect('/admin/login');
  const id = req.params.id;
  const name = (req.body.name || '').trim();
  if (!name) return res.redirect('/admin/dashboard');

  try {
    await db.runAsync('UPDATE users SET name = ? WHERE id = ?', name, id);
  } catch (e) {
    console.error(e.message);
  }

  res.redirect('/admin/dashboard');
});

app.post('/admin/delete/:id', async (req, res) => {
  const code = req.session.adminCode;
  if (code !== ADMIN_CODE) return res.redirect('/admin/login');
  const id = req.params.id;
  await db.runAsync('DELETE FROM users WHERE id = ?', id);
  res.redirect('/admin/dashboard');
});

// Start server
initDb().then(() => {
  app.listen(3000, () => console.log('Server running on http://localhost:3000'));
}).catch(err => { console.error(err); process.exit(1); });

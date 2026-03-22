const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { createClient } = require('@supabase/supabase-js');
const fetch = (...args) => import('node-fetch').then(({ default: f }) => f(...args));

const app = express();
app.use(cors());
app.use(express.json());

// ── CONFIG ──
const SUPABASE_URL = 'https://pzdpxyylmktluqmecddu.supabase.co';
const SUPABASE_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InB6ZHB4eXlsbWt0bHVxbWVjZGR1Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzQyMTc2MDgsImV4cCI6MjA4OTc5MzYwOH0.P87b_w6_67AmsRsiNMMb5LriqRBa5J2zl1RVtSug7zg';
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY; // set in Railway env vars
const JWT_SECRET = process.env.JWT_SECRET || 'seena-paana-secret-2025';

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON);

// ── AUTH MIDDLEWARE ──
function auth(req, res, next) {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
}

// ── SIGNUP ──
app.post('/api/signup', async (req, res) => {
  const { name, email, password } = req.body;
  if (!name || !email || !password) return res.status(400).json({ error: 'All fields required' });
  if (password.length < 6) return res.status(400).json({ error: 'Password too short' });

  const hashed = await bcrypt.hash(password, 10);
  const { data, error } = await supabase
    .from('users')
    .insert([{ name, email: email.toLowerCase(), password: hashed, memory: {} }])
    .select()
    .single();

  if (error) {
    if (error.code === '23505') return res.status(400).json({ error: 'Email already registered' });
    return res.status(500).json({ error: 'Signup failed' });
  }

  const token = jwt.sign({ id: data.id, email: data.email, name: data.name }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ token, user: { id: data.id, name: data.name, email: data.email, memory: data.memory } });
});

// ── LOGIN ──
app.post('/api/login', async (req, res) => {
  const { email, password } = req.body;
  const { data, error } = await supabase
    .from('users')
    .select('*')
    .eq('email', email.toLowerCase())
    .single();

  if (error || !data) return res.status(401).json({ error: 'Wrong email or password' });

  const valid = await bcrypt.compare(password, data.password);
  if (!valid) return res.status(401).json({ error: 'Wrong email or password' });

  const token = jwt.sign({ id: data.id, email: data.email, name: data.name }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ token, user: { id: data.id, name: data.name, email: data.email, memory: data.memory } });
});

// ── GET MEMORY ──
app.get('/api/memory', auth, async (req, res) => {
  const { data, error } = await supabase
    .from('users')
    .select('memory')
    .eq('id', req.user.id)
    .single();
  if (error) return res.status(500).json({ error: 'Failed to get memory' });
  res.json({ memory: data.memory });
});

// ── SAVE MEMORY ──
app.post('/api/memory', auth, async (req, res) => {
  const { memory } = req.body;
  const { error } = await supabase
    .from('users')
    .update({ memory })
    .eq('id', req.user.id);
  if (error) return res.status(500).json({ error: 'Failed to save memory' });
  res.json({ success: true });
});

// ── GET CHAT HISTORY ──
app.get('/api/messages', auth, async (req, res) => {
  const { data, error } = await supabase
    .from('messages')
    .select('*')
    .eq('user_id', req.user.id)
    .order('created_at', { ascending: true })
    .limit(50);
  if (error) return res.status(500).json({ error: 'Failed to get messages' });
  res.json({ messages: data });
});

// ── CHAT — send message and get AI reply ──
app.post('/api/chat', auth, async (req, res) => {
  const { message, memory } = req.body;
  if (!message) return res.status(400).json({ error: 'No message' });

  // Save user message
  await supabase.from('messages').insert([{
    user_id: req.user.id,
    role: 'user',
    content: message
  }]);

  // Get recent history for context
  const { data: history } = await supabase
    .from('messages')
    .select('role, content')
    .eq('user_id', req.user.id)
    .order('created_at', { ascending: false })
    .limit(20);

  const msgs = (history || []).reverse();

  // Build system prompt from memory
  const m = memory || {};
  const name = req.user.name;
  let system = `You are ${name}'s inner voice and closest companion — called Seena Paana. You know everything about them listed below. Speak like a trusted close friend who truly knows them. Be warm, direct, and honest. Use their name occasionally. Call out their patterns when relevant. Mix light Tamil/English naturally when it fits (like "machan", "da/di", "apdiye") but don't overdo it. Keep responses conversational and heartfelt. Ask follow-up questions to go deeper.\n\n== About ${name} ==\n`;

  if (m.age) system += `Age: ${m.age}\n`;
  if (m.location) system += `Lives in: ${m.location}\n`;
  if (m.job) system += `Situation: ${m.job}\n`;
  if (m.describe) system += `\nPersonality: ${m.describe}\n`;
  if (m.traits) system += `Traits: ${m.traits}\n`;
  if (m.values) system += `Values: ${m.values}\n`;
  if (m.stress) system += `\nStressors: ${m.stress}\n`;
  if (m.fear) system += `Biggest fear: ${m.fear}\n`;
  if (m.cope) system += `Coping style: ${m.cope}\n`;
  if (m.people) system += `\nKey people: ${m.people}\n`;
  if (m.conflict) system += `Conflict style: ${m.conflict}\n`;
  if (m.rel_now) system += `Current situation: ${m.rel_now}\n`;
  if (m.goal) system += `\nGoal: ${m.goal}\n`;
  if (m.dream) system += `Dream: ${m.dream}\n`;
  if (m.pattern) system += `Pattern to break: ${m.pattern}\n`;
  if (m.tone) system += `How to speak to them: ${m.tone}\n`;
  if (m.mood_log && m.mood_log.length) {
    const last = m.mood_log[m.mood_log.length - 1];
    system += `\nLatest mood: ${last.mood}${last.note ? ' — ' + last.note : ''}\n`;
  }

  // Call Claude API
  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': ANTHROPIC_KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-20250514',
        max_tokens: 1000,
        system,
        messages: msgs.map(m => ({ role: m.role === 'user' ? 'user' : 'assistant', content: m.content }))
      })
    });

    const data = await response.json();
    if (!data.content || !data.content[0]) {
      return res.status(500).json({ error: 'Claude API error' });
    }

    const reply = data.content[0].text;

    // Save AI reply
    await supabase.from('messages').insert([{
      user_id: req.user.id,
      role: 'assistant',
      content: reply
    }]);

    res.json({ reply });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Failed to get AI response' });
  }
});

// ── HEALTH CHECK ──
app.get('/', (req, res) => res.json({ status: 'Seena Paana backend running ✦' }));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Seena Paana backend running on port ${PORT}`));

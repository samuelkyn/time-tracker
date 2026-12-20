import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 4400;

function resolveDataDir() {
  if (process.env.TIMETRACKER_DATA_DIR) return process.env.TIMETRACKER_DATA_DIR;
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'TimeTracker');
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'TimeTracker');
  }
  return path.join(os.homedir(), '.local', 'share', 'TimeTracker');
}

const DATA_DIR = resolveDataDir();
const JSON_FILE = path.join(DATA_DIR, 'entries.json');
const CSV_FILE = path.join(DATA_DIR, 'entries.csv');
const ACTIVITY_JSON_FILE = path.join(DATA_DIR, 'activity.json');
const ACTIVITY_CSV_FILE = path.join(DATA_DIR, 'activity.csv');
const CATEGORIES_FILE = path.join(DATA_DIR, 'categories.json');
const AI_CONFIG_FILE = path.join(DATA_DIR, 'ai-config.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const RELOAD_FLAG_FILE = path.join(DATA_DIR, '.activity_reload');
const ICONS_DIR = path.join(DATA_DIR, 'icons');

const DEFAULT_SETTINGS = {
  dailyGoalHours: 6,
  idleTimeoutSeconds: 300,
  ignoredApps: ['Time Tracker'],
  breakReminderMinutes: 90,
  distractionSites: ['youtube.com', 'instagram.com', 'tiktok.com', 'x.com', 'twitter.com', 'reddit.com'],
  distractionAlertSeconds: 120,
  darkMode: false,
  soundsEnabled: true,
  hourlyRate: 0,
  currency: 'R$',
  projects: [],
  tagColors: {},
};
const HTML_FILE = path.join(__dirname, 'index.html');

function sanitizeName(name) {
  return String(name || '').replace(/[^a-zA-Z0-9_-]/g, '_');
}

function readJsonFile(filePath, fallback) {
  ensureDataDir();
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function maybeWriteDailyBackup(stateJsonStr) {
  try {
    const backupDir = path.join(DATA_DIR, 'backups');
    if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });
    const d = new Date();
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const backupPath = path.join(backupDir, `entries-${iso}.json`);
    if (!fs.existsSync(backupPath)) {
      writeFileAtomic(backupPath, stateJsonStr);
      // Keep only the 7 most recent daily backups
      const files = fs.readdirSync(backupDir)
        .filter((f) => /^entries-\d{4}-\d{2}-\d{2}\.json$/.test(f))
        .sort();
      while (files.length > 7) {
        const oldest = files.shift();
        try { fs.unlinkSync(path.join(backupDir, oldest)); } catch {}
      }
    }
  } catch {}
}

function writeJsonFile(filePath, data) {
  ensureDataDir();
  writeFileAtomic(filePath, JSON.stringify(data, null, 2) + '\n');
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 5_000_000) req.destroy();
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

const DEFAULT_STATE = {
  active: null,
  entries: [],
};

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function escapeCsv(value) {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatDuration(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return [h, m, s].map((n) => String(n).padStart(2, '0')).join(':');
}

function writeCsv(state) {
  const header = ['id', 'task', 'project', 'tags', 'start_iso', 'end_iso', 'duration_hms', 'duration_seconds', 'status'];
  const rows = [];

  if (state.active) {
    const startMs = state.active.start;
    const elapsedMs = Date.now() - startMs;
    rows.push([
      state.active.id,
      state.active.task,
      state.active.project || '',
      Array.isArray(state.active.tags) ? state.active.tags.join(';') : (state.active.tags || ''),
      new Date(startMs).toISOString(),
      '',
      formatDuration(elapsedMs),
      Math.max(0, Math.floor(elapsedMs / 1000)),
      'running',
    ]);
  }

  for (const e of state.entries) {
    const durMs = Math.max(0, (e.end ?? Date.now()) - e.start);
    rows.push([
      e.id,
      e.task,
      e.project || '',
      Array.isArray(e.tags) ? e.tags.join(';') : (e.tags || ''),
      new Date(e.start).toISOString(),
      e.end ? new Date(e.end).toISOString() : '',
      formatDuration(durMs),
      Math.floor(durMs / 1000),
      'done',
    ]);
  }

  const csv = [header.join(','), ...rows.map((r) => r.map(escapeCsv).join(','))].join('\n') + '\n';
  writeFileAtomic(CSV_FILE, csv);
}

function readState() {
  ensureDataDir();
  if (!fs.existsSync(JSON_FILE)) {
    saveState(DEFAULT_STATE);
    return DEFAULT_STATE;
  }
  try {
    const raw = fs.readFileSync(JSON_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      active: parsed.active ?? null,
      entries: Array.isArray(parsed.entries) ? parsed.entries : [],
    };
  } catch {
    return DEFAULT_STATE;
  }
}

function saveState(state) {
  ensureDataDir();
  const normalized = {
    active: state.active ?? null,
    entries: Array.isArray(state.entries) ? state.entries : [],
  };
  const jsonStr = JSON.stringify(normalized, null, 2) + '\n';
  writeFileAtomic(JSON_FILE, jsonStr);
  maybeWriteDailyBackup(jsonStr);
  writeCsv(normalized);
  return normalized;
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://localhost:${PORT}`);

  if (req.method === 'GET' && url.pathname === '/') {
    const html = fs.readFileSync(HTML_FILE, 'utf8');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/state') {
    sendJson(res, 200, readState());
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/state') {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 5_000_000) req.destroy();
    });
    req.on('end', () => {
      try {
        const next = JSON.parse(body || '{}');
        const saved = saveState(next);
        sendJson(res, 200, { ok: true, state: saved, savedAt: new Date().toISOString() });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: 'Invalid JSON payload' });
      }
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/export.csv') {
    readState();
    const csv = fs.readFileSync(CSV_FILE, 'utf8');
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="entries.csv"',
    });
    res.end(csv);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/activity') {
    ensureDataDir();
    if (!fs.existsSync(ACTIVITY_JSON_FILE)) {
      sendJson(res, 200, {});
      return;
    }
    try {
      const raw = fs.readFileSync(ACTIVITY_JSON_FILE, 'utf8');
      sendJson(res, 200, JSON.parse(raw || '{}'));
    } catch {
      sendJson(res, 200, {});
    }
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/activity.csv') {
    ensureDataDir();
    if (!fs.existsSync(ACTIVITY_CSV_FILE)) {
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="activity.csv"',
      });
      res.end('date,type,name,seconds,duration_hms\n');
      return;
    }
    const csv = fs.readFileSync(ACTIVITY_CSV_FILE, 'utf8');
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="activity.csv"',
    });
    res.end(csv);
    return;
  }

  if (req.method === 'GET' && url.pathname.startsWith('/api/icons/')) {
    const rawName = decodeURIComponent(url.pathname.slice('/api/icons/'.length));
    const safeName = sanitizeName(rawName.replace(/\.png$/i, '')) + '.png';
    const iconPath = path.join(ICONS_DIR, safeName);
    if (fs.existsSync(iconPath)) {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600' });
      res.end(fs.readFileSync(iconPath));
      return;
    }
    res.writeHead(404);
    res.end();
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/settings') {
    const saved = readJsonFile(SETTINGS_FILE, {});
    sendJson(res, 200, { ...DEFAULT_SETTINGS, ...saved });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/settings') {
    readBody(req).then((body) => {
      try {
        const next = JSON.parse(body || '{}');
        const current = { ...DEFAULT_SETTINGS, ...readJsonFile(SETTINGS_FILE, {}) };
        const updated = {
          dailyGoalHours: Number(next.dailyGoalHours ?? current.dailyGoalHours) || 6,
          idleTimeoutSeconds: Math.max(0, Number(next.idleTimeoutSeconds ?? current.idleTimeoutSeconds) || 0),
          ignoredApps: Array.isArray(next.ignoredApps)
            ? next.ignoredApps.map((s) => String(s).trim()).filter(Boolean)
            : current.ignoredApps,
          darkMode: typeof next.darkMode === 'boolean' ? next.darkMode : current.darkMode,
          soundsEnabled: typeof next.soundsEnabled === 'boolean' ? next.soundsEnabled : current.soundsEnabled,
          breakReminderMinutes: Math.max(0, Number(next.breakReminderMinutes ?? current.breakReminderMinutes) || 0),
          distractionAlertSeconds: Math.max(0, Number(next.distractionAlertSeconds ?? current.distractionAlertSeconds) || 120),
          distractionSites: Array.isArray(next.distractionSites)
            ? next.distractionSites.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
            : (current.distractionSites || DEFAULT_SETTINGS.distractionSites),
          hourlyRate: Math.max(0, Number(next.hourlyRate ?? current.hourlyRate) || 0),
          currency: next.currency ? String(next.currency).trim() : (current.currency || 'R$'),
          projects: Array.isArray(next.projects) ? next.projects : current.projects,
          tagColors: next.tagColors && typeof next.tagColors === 'object' ? next.tagColors : (current.tagColors || {}),
        };
        writeJsonFile(SETTINGS_FILE, updated);
        sendJson(res, 200, { ok: true, settings: updated });
      } catch {
        sendJson(res, 400, { ok: false, error: 'Invalid JSON' });
      }
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/activity/reset') {
    readBody(req).then((body) => {
      try {
        const payload = JSON.parse(body || '{}');
        const mode = payload.mode || 'day';
        const date = payload.date;
        const activity = readJsonFile(ACTIVITY_JSON_FILE, {});
        if (mode === 'all') {
          writeJsonFile(ACTIVITY_JSON_FILE, {});
        } else if (date && activity[date]) {
          delete activity[date];
          writeJsonFile(ACTIVITY_JSON_FILE, activity);
        }
        // Signal App.swift to reload store from disk
        ensureDataDir();
        fs.writeFileSync(RELOAD_FLAG_FILE, String(Date.now()), 'utf8');
        sendJson(res, 200, { ok: true });
      } catch {
        sendJson(res, 400, { ok: false, error: 'Invalid JSON' });
      }
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/state/import') {
    readBody(req).then((body) => {
      try {
        const imported = JSON.parse(body || '{}');
        if (!Array.isArray(imported.entries)) {
          sendJson(res, 400, { ok: false, error: 'Missing entries array' });
          return;
        }
        const normalized = {
          active: imported.active || null,
          entries: imported.entries,
        };
        writeJsonFile(JSON_FILE, normalized);
        writeCsv(normalized);
        sendJson(res, 200, { ok: true, state: normalized });
      } catch {
        sendJson(res, 400, { ok: false, error: 'Invalid JSON' });
      }
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/categories') {
    sendJson(res, 200, readJsonFile(CATEGORIES_FILE, { apps: {}, sites: {} }));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/categories') {
    readBody(req).then((body) => {
      try {
        const next = JSON.parse(body || '{}');
        const normalized = { apps: next.apps || {}, sites: next.sites || {} };
        writeJsonFile(CATEGORIES_FILE, normalized);
        sendJson(res, 200, { ok: true, categories: normalized });
      } catch {
        sendJson(res, 400, { ok: false, error: 'Invalid JSON' });
      }
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/ai/config') {
    const cfg = readJsonFile(AI_CONFIG_FILE, {});
    const provider = cfg.provider || 'openrouter';
    const rawKey = String(cfg.apiKey || '').trim();
    const maskedKey = rawKey
      ? (rawKey.length <= 8 ? '••••••••' : `${rawKey.slice(0, 4)}••••••••${rawKey.slice(-4)}`)
      : '';
    sendJson(res, 200, {
      provider,
      hasKey: Boolean(rawKey),
      maskedKey,
      model: cfg.model || 'openrouter/free',
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/ai/config') {
    readBody(req).then((body) => {
      try {
        const next = JSON.parse(body || '{}');
        const current = readJsonFile(AI_CONFIG_FILE, {});
        const provider = next.provider ? String(next.provider).trim().toLowerCase() : (current.provider || 'openrouter');
        const updated = {
          provider,
          apiKey: next.apiKey !== undefined ? String(next.apiKey).trim() : (current.apiKey || ''),
          model: next.model ? String(next.model).trim() : (current.model || 'openrouter/free'),
        };
        writeJsonFile(AI_CONFIG_FILE, updated);
        const rawKey = String(updated.apiKey || '').trim();
        const maskedKey = rawKey
          ? (rawKey.length <= 8 ? '••••••••' : `${rawKey.slice(0, 4)}••••••••${rawKey.slice(-4)}`)
          : '';
        sendJson(res, 200, { ok: true, provider: updated.provider, hasKey: Boolean(rawKey), maskedKey, model: updated.model });
      } catch {
        sendJson(res, 400, { ok: false, error: 'Invalid JSON' });
      }
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/ai/chat') {
    readBody(req).then(async (body) => {
      try {
        const { message, lang } = JSON.parse(body || '{}');
        const cfg = readJsonFile(AI_CONFIG_FILE, {});
        const provider = (cfg.provider || 'openrouter').toLowerCase();
        const needsKey = provider !== 'ollama';
        if (needsKey && !cfg.apiKey) {
          sendJson(res, 400, { ok: false, error: `Configure your API key for ${provider} in the chat gear icon.` });
          return;
        }
        const state = readState();
        const activity = readJsonFile(ACTIVITY_JSON_FILE, {});
        const categories = readJsonFile(CATEGORIES_FILE, { apps: {}, sites: {} });
        const today = new Date().toISOString().slice(0, 10);
        const dayAct = activity[today] || { apps: {}, sites: {} };
        const todayEntries = state.entries.filter((e) => new Date(e.start).toISOString().slice(0, 10) === today);

        const trackerSummary = todayEntries.map((e) => `${e.task} (${formatDuration((e.end || Date.now()) - e.start)})`).join(', ') || 'none';
        const appsSummary = Object.entries(dayAct.apps || {})
          .sort((a, b) => b[1] - a[1])
          .map(([k, s]) => `${k}: ${formatDuration(s * 1000)} [${categories.apps?.[k] || 'neutral'}]`)
          .join(', ') || 'none';
        const sitesSummary = Object.entries(dayAct.sites || {})
          .sort((a, b) => b[1] - a[1])
          .slice(0, 20)
          .map(([k, s]) => `${k}: ${formatDuration(s * 1000)} [${categories.sites?.[k] || 'neutral'}]`)
          .join(', ') || 'none';

        const LANG_LABELS = { en: 'English', pt: 'Portuguese (BR)', es: 'Spanish', fr: 'French', de: 'German', zh: 'Chinese', ja: 'Japanese' };
        const replyLang = LANG_LABELS[lang] || 'English';
        const systemPrompt = [
          'You are a concise, objective personal focus and productivity assistant inside a local macOS Time Tracker.',
          `Always reply in ${replyLang}, clearly, concisely, and with actionable advice.`,
          `Today's real data (${today}):`,
          `- Tracker tasks: ${trackerSummary}`,
          `- Active apps: ${appsSummary}`,
          `- Top sites: ${sitesSummary}`,
        ].join('\n');
        const userMsg = String(message || 'Analyze my day and give me practical focus suggestions.');

        let reply = '';
        if (provider === 'anthropic') {
          const model = cfg.model || 'claude-3-5-sonnet-latest';
          const apiRes = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: {
              'x-api-key': cfg.apiKey,
              'anthropic-version': '2023-06-01',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ model, max_tokens: 1024, system: systemPrompt, messages: [{ role: 'user', content: userMsg }] }),
          });
          const data = await apiRes.json();
          if (!apiRes.ok) { sendJson(res, 502, { ok: false, error: data?.error?.message || 'Anthropic API error.' }); return; }
          reply = data?.content?.[0]?.text || 'No response from model.';
        } else if (provider === 'gemini') {
          const model = cfg.model || 'gemini-2.0-flash';
          const apiRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: systemPrompt }] },
              contents: [{ role: 'user', parts: [{ text: userMsg }] }],
            }),
          });
          const data = await apiRes.json();
          if (!apiRes.ok) { sendJson(res, 502, { ok: false, error: data?.error?.message || 'Gemini API error.' }); return; }
          reply = data?.candidates?.[0]?.content?.parts?.[0]?.text || 'No response from model.';
        } else {
          const ENDPOINTS = {
            openrouter: { url: 'https://openrouter.ai/api/v1/chat/completions', model: 'openrouter/free', extra: { 'HTTP-Referer': 'http://localhost:4400', 'X-Title': 'Time Tracker Local' } },
            openai: { url: 'https://api.openai.com/v1/chat/completions', model: 'gpt-4o-mini', extra: {} },
            deepseek: { url: 'https://api.deepseek.com/chat/completions', model: 'deepseek-chat', extra: {} },
            groq: { url: 'https://api.groq.com/openai/v1/chat/completions', model: 'llama-3.3-70b-versatile', extra: {} },
            ollama: { url: 'http://127.0.0.1:11434/v1/chat/completions', model: 'llama3.2', extra: {} },
          };
          const target = ENDPOINTS[provider] || ENDPOINTS.openrouter;
          const headers = { 'Content-Type': 'application/json', ...target.extra };
          if (needsKey) headers['Authorization'] = `Bearer ${cfg.apiKey}`;
          const apiRes = await fetch(target.url, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: cfg.model || target.model,
              messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userMsg },
              ],
            }),
          });
          const data = await apiRes.json();
          if (!apiRes.ok) { sendJson(res, 502, { ok: false, error: data?.error?.message || `Error calling ${provider}.` }); return; }
          reply = data?.choices?.[0]?.message?.content || 'No response from model.';
        }

        sendJson(res, 200, { ok: true, reply });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: 'Internal error while processing chat.' });
      }
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/export/save') {
    readBody(req).then((body) => {
      try {
        const { filename, content } = JSON.parse(body || '{}');
        const safeName = path.basename(String(filename || 'export.txt')).replace(/[^a-zA-Z0-9._-]/g, '_');
        const downloadsDir = path.join(os.homedir(), 'Downloads');
        fs.mkdirSync(downloadsDir, { recursive: true });
        const dest = path.join(downloadsDir, safeName);
        fs.writeFileSync(dest, String(content ?? ''), 'utf8');
        sendJson(res, 200, { ok: true, filename: safeName, path: dest });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: 'Failed to save export file.' });
      }
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});

server.listen(PORT, '127.0.0.1', () => {
  readState();
  console.log(`Time Tracker rodando em http://localhost:${PORT}`);
  console.log(`Dados salvos em ${DATA_DIR}`);
});

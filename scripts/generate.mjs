#!/usr/bin/env node
// Generates the pixel-art profile cards into ./assets
//   node scripts/generate.mjs          -> live data from GitHub (needs GITHUB_TOKEN or PROFILE_TOKEN)
//   node scripts/generate.mjs --demo   -> fake data, no network (for previewing the design)
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const DEMO = process.argv.includes('--demo');
const cfg = JSON.parse(await readFile(new URL('../profile.json', import.meta.url), 'utf8'));
const USER = process.env.PROFILE_USER || cfg.username;
const TOKEN = process.env.PROFILE_TOKEN || process.env.GITHUB_TOKEN;
const WEEKS = cfg.weeksShown || 26;

const C = {
  card: '#27232a', line: '#3b353f', text: '#f4f0ea', dim: '#9d97a3',
  track: '#3f3c42', accent: cfg.accent || '#4ade80',
  heat: ['#37333c', '#14532d', '#15803d', '#22c55e', '#86efac'],
};
const FONT = `'JetBrains Mono','SF Mono',Menlo,Consolas,'DejaVu Sans Mono',monospace`;

/* ---------- helpers ---------- */
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const cut = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const fmt = (n) => (n >= 10000 ? Math.round(n / 1000) + 'k' : n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n));
const R = (x, y, w, h, fill, extra = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"${extra}/>`;
const RA = (x, y, w, h, fill, anim, extra = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"${extra}>${anim}</rect>`;
const blink = (values, dur) => `<animate attributeName="opacity" values="${values}" dur="${dur}" repeatCount="indefinite"/>`;
const T = (x, y, txt, attrs = '') => `<text x="${x}" y="${y}" ${attrs}>${esc(txt)}</text>`;
const svg = (w, h, body, vbW = w, vbH = h) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${vbW} ${vbH}" font-family="${FONT}" shape-rendering="crispEdges">${body}</svg>\n`;

function hash(str) { let h = 2166136261; for (const ch of str) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
function rng(seed) { let a = seed; return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function lum(hex) { const n = parseInt(hex.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; }

// symmetric 5x5 pixel avatar; `size` must be a multiple of 7
function identicon(seed, x, y, size, fg, bg) {
  const r = rng(hash(seed)), cell = size / 7;
  let out = R(x, y, size, size, bg);
  for (let row = 0; row < 5; row++)
    for (let col = 0; col < 3; col++)
      if (r() > 0.45) for (const c of col === 2 ? [2] : [col, 4 - col]) out += R(x + (c + 1) * cell, y + (row + 1) * cell, cell, cell, fg);
  return out;
}

const ABBR = { Rust: 'Rs', Go: 'Go', JavaScript: 'JS', TypeScript: 'TS', 'C++': 'C+', 'C#': 'C#', Python: 'Py', Shell: 'Sh', Kotlin: 'Kt', Slint: 'Sl' };
const abbr = (n) => ABBR[n] || n.slice(0, 2);

const card = (w, h, y = 0) => `<rect x="1" y="${y + 1}" width="${w - 2}" height="${h - 2}" rx="8" fill="${C.card}" stroke="${C.line}"/>`;
const heading = (txt, x = 24, y = 34) => T(x, y, '> ' + txt, `fill="${C.accent}" font-size="12" letter-spacing="2"`);

/* ---------- data ---------- */
async function gql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `bearer ${TOKEN}`, 'Content-Type': 'application/json', 'User-Agent': 'profile-cards' },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (!res.ok || json.errors) throw new Error('GitHub GraphQL failed: ' + JSON.stringify(json.errors || json.message));
  return json.data;
}

async function recentCommits() {
  try {
    const res = await fetch(`https://api.github.com/users/${USER}/events/public?per_page=50`, {
      headers: { Authorization: `bearer ${TOKEN}`, 'User-Agent': 'profile-cards' },
    });
    const events = await res.json();
    const lines = [];
    for (const e of events) {
      if (e.type !== 'PushEvent') continue;
      for (const c of [...(e.payload.commits || [])].reverse())
        lines.push(`${e.repo.name.split('/')[1]}: ${c.message.split('\n')[0]}`);
    }
    return lines.slice(0, 4);
  } catch { return []; }
}

function streaks(days) {
  const today = new Date().toISOString().slice(0, 10);
  const d = days.filter((x) => x.date <= today);
  let best = 0, run = 0;
  for (const x of d) { run = x.count > 0 ? run + 1 : 0; best = Math.max(best, run); }
  let cur = 0, i = d.length - 1;
  if (i >= 0 && d[i].count === 0) i--; // today may not have activity yet
  for (; i >= 0 && d[i].count > 0; i--) cur++;
  return { cur, best };
}

async function loadLive() {
  if (!TOKEN) throw new Error('Set GITHUB_TOKEN (or PROFILE_TOKEN) or run with --demo');
  const data = await gql(`query($login:String!){ user(login:$login){
      name login bio followers{totalCount}
      repositories(ownerAffiliations:OWNER,isFork:false,privacy:PUBLIC,first:100,orderBy:{field:PUSHED_AT,direction:DESC}){
        totalCount
        nodes{ name description stargazerCount primaryLanguage{name color}
               languages(first:8,orderBy:{field:SIZE,direction:DESC}){ edges{ size node{ name color } } } } }
      pinnedItems(first:6,types:REPOSITORY){ nodes{ ... on Repository{ name } } }
      contributionsCollection{ totalCommitContributions totalPullRequestContributions
        contributionCalendar{ totalContributions weeks{ contributionDays{ date contributionCount } } } }
  } }`, { login: USER });
  const u = data.user;
  const repos = u.repositories.nodes;

  const totals = new Map();
  for (const r of repos) for (const e of r.languages.edges) {
    const t = totals.get(e.node.name) || { name: e.node.name, color: e.node.color || '#8b8b8b', size: 0 };
    t.size += e.size; totals.set(e.node.name, t);
  }
  const all = [...totals.values()].sort((a, b) => b.size - a.size);
  const sum = all.reduce((s, l) => s + l.size, 0) || 1;
  const langs = all.slice(0, 5).map((l) => ({ ...l, pct: Math.round((l.size / sum) * 100) }));

  const pinned = u.pinnedItems.nodes.map((n) => n.name);
  const wanted = cfg.projects?.length ? cfg.projects : pinned;
  let projects = wanted.map((n) => repos.find((r) => r.name.toLowerCase() === n.toLowerCase())).filter(Boolean);
  if (!projects.length) projects = [...repos].sort((a, b) => b.stargazerCount - a.stargazerCount).slice(0, 4);
  projects = projects.slice(0, 6).map((r) => ({
    name: r.name, desc: r.description || 'A project in progress.', stars: r.stargazerCount,
    lang: r.primaryLanguage?.name || '', color: r.primaryLanguage?.color || '#8b8b8b',
  }));

  const cal = u.contributionsCollection.contributionCalendar;
  const days = cal.weeks.flatMap((w) => w.contributionDays).map((d) => ({ date: d.date, count: d.contributionCount }));
  return {
    name: u.name || u.login, login: u.login, bio: u.bio, followers: u.followers.totalCount,
    repoCount: u.repositories.totalCount, stars: repos.reduce((s, r) => s + r.stargazerCount, 0),
    commits: u.contributionsCollection.totalCommitContributions, prs: u.contributionsCollection.totalPullRequestContributions,
    weeks: cal.weeks, total: cal.totalContributions, ...streaks(days),
    langs, projects, log: await recentCommits(),
  };
}

function loadDemo() {
  const r = rng(7), weeks = [];
  const start = new Date(); start.setUTCDate(start.getUTCDate() - 7 * 52);
  start.setUTCDate(start.getUTCDate() - start.getUTCDay());
  for (let w = 0; w < 53; w++) {
    const contributionDays = [];
    for (let d = 0; d < 7; d++) {
      const dt = new Date(start); dt.setUTCDate(start.getUTCDate() + w * 7 + d);
      if (dt > new Date()) break;
      contributionDays.push({ date: dt.toISOString().slice(0, 10), contributionCount: r() > 0.55 ? Math.floor(r() * 9) : 0 });
    }
    weeks.push({ contributionDays });
  }
  const days = weeks.flatMap((w) => w.contributionDays).map((d) => ({ date: d.date, count: d.contributionCount }));
  return {
    name: USER, login: USER, followers: 12, repoCount: 9, stars: 48, commits: 312, prs: 21,
    weeks, total: days.reduce((s, d) => s + d.count, 0), ...streaks(days),
    langs: [
      { name: 'Rust', color: '#dea584', pct: 53 }, { name: 'Slint', color: '#2d6bdb', pct: 37 },
      { name: 'Python', color: '#3572A5', pct: 3 }, { name: 'Kotlin', color: '#A97BFF', pct: 3 }, { name: 'Shell', color: '#89e051', pct: 3 },
    ],
    projects: [
      { name: 'Nocturne', desc: 'A project in progress.', stars: 3, lang: 'Rust', color: '#dea584' },
      { name: 'Rivet', desc: 'Small tools for patch workflows and review.', stars: 1, lang: 'Python', color: '#3572A5' },
    ],
    log: ['Nocturne: Add Wayland atelier with', 'Rivet: Merge pull request #4 from D', 'Rivet: Drop the completion check for', 'Nocturne: Overwrite the earlier pack'],
  };
}

/* ---------- cards ---------- */
function hero(d) {
  let s = '';
  // wall + floor
  s += R(0, 0, 400, 150, '#2b2631');
  for (let x = 0; x < 400; x += 24) s += R(x, 0, 12, 150, '#2f2a36');
  s += R(0, 150, 400, 50, '#6b4429');
  for (let y = 150, i = 0; y < 200; y += 12, i++) {
    s += R(0, y, 400, 2, '#55351f');
    for (let x = (i % 2) * 30; x < 400; x += 60) s += R(x, y, 2, 12, '#55351f');
  }
  s += R(0, 146, 400, 4, '#3b2616');

  // window
  s += R(28, 22, 96, 66, '#17151c');
  for (const [x, y, w, h] of [[32, 26, 42, 26], [78, 26, 42, 26], [32, 56, 42, 28], [78, 56, 42, 28]]) s += R(x, y, w, h, '#78bff0');
  s += R(40, 33, 14, 4, '#fff') + R(44, 30, 8, 3, '#fff') + R(96, 31, 12, 10, '#ffd34e') + R(98, 29, 8, 2, '#ffd34e') + R(98, 41, 8, 2, '#ffd34e');
  s += R(24, 88, 104, 5, '#6a4a33');

  // nameplate
  const name = d.login.toUpperCase();
  const fs = Math.min(14, 88 / (name.length * 0.66));
  s += R(165, 0, 1, 14, '#c9b98f') + R(235, 0, 1, 14, '#c9b98f');
  s += R(150, 14, 100, 24, '#2a2230') + R(152, 16, 96, 20, '#f1e3c0');
  s += T(200, 31, name, `text-anchor="middle" font-size="${fs.toFixed(1)}" font-weight="700" letter-spacing="1.5" fill="#2a2230"`);

  // clock
  s += `<circle cx="360" cy="38" r="15" fill="#f1e3c0" stroke="#3b2616" stroke-width="3"/>` + R(359, 28, 2, 10, '#2a2230');
  s += `<g>${R(360, 37, 8, 2, '#2a2230')}<animateTransform attributeName="transform" type="rotate" from="0 360 38" to="360 360 38" dur="60s" repeatCount="indefinite"/></g>`;

  // shelves: one book per language
  s += R(304, 96, 88, 4, '#7a5233') + R(304, 100, 88, 1, '#3b2616');
  d.langs.slice(0, 6).forEach((l, i) => {
    const w = 7 + (i % 3) * 2, h = 14 + ((i * 5) % 9), x = 309 + i * 13;
    s += R(x, 96 - h, w, h, l.color) + R(x + 1, 96 - h + 3, w - 2, 1, '#fff', ' fill-opacity=".4"') + R(x + 1, 96 - 4, w - 2, 1, '#000', ' fill-opacity=".25"');
  });
  s += R(304, 126, 88, 4, '#7a5233') + R(304, 130, 88, 1, '#3b2616');
  s += R(310, 110, 14, 16, '#17151c') + R(312, 112, 10, 12, '#e9b872') + R(314, 116, 6, 8, '#b5603d');
  s += R(344, 120, 24, 6, '#b85c5c') + R(346, 114, 22, 6, '#5c8fb8') + R(345, 108, 23, 6, '#7aa85c');

  // chair (behind desk)
  s += R(206, 100, 6, 30, '#24222c') + R(180, 128, 36, 6, '#24222c') + R(196, 134, 4, 12, '#24222c') + R(184, 146, 28, 3, '#24222c');

  // desk
  s += R(92, 112, 206, 6, '#8f5c3b') + R(92, 112, 206, 1, '#ad7550') + R(98, 118, 6, 32, '#6e452c') + R(286, 118, 6, 32, '#6e452c') + R(104, 118, 182, 3, '#000', ' fill-opacity=".25"');

  // lamp
  s += `<polygon points="78,72 106,72 120,112 64,112" fill="#f2c94c" fill-opacity=".08"/>`;
  s += R(91, 72, 3, 38, '#2b2a35') + R(84, 108, 18, 4, '#2b2a35') + `<polygon points="78,72 106,72 100,58 84,58" fill="#f2c94c"/>`;

  // monitor + live commit log
  s += R(112, 46, 138, 62, '#3b3a48') + R(116, 50, 130, 52, '#18202d') + R(176, 108, 10, 4, '#2b2a35') + R(166, 110, 30, 2, '#2b2a35');
  const log = d.log.length ? d.log : ['(no recent public pushes yet)'];
  const lines = [['$ git log --oneline', C.accent], ...log.slice(0, 4).map((l, i) => [cut(l, 38), i % 2 ? '#e6e1ea' : '#9ad1ff'])];
  lines.forEach(([t, col], i) => (s += T(120, 58 + i * 8, t, `font-size="5.2" fill="${col}"`)));
  const py = 58 + lines.length * 8;
  s += T(120, py, '$', `font-size="5.2" fill="${C.accent}"`) + RA(126, py - 5, 3, 5, C.accent, blink('1;0;1', '1.1s'));

  // mug + steam
  s += R(268, 100, 12, 12, '#ece7e1') + R(280, 103, 3, 6, '#ece7e1') + R(269, 100, 10, 2, '#6b3f26');
  s += RA(272, 93, 1, 5, '#fff', blink('.1;.6;.1', '2.4s'), ' fill-opacity=".8"');

  // plant
  s += R(62, 100, 2, 30, '#2f7a3a') + R(54, 104, 8, 4, '#3fa14f') + R(64, 110, 10, 4, '#3fa14f') + R(52, 116, 10, 4, '#3fa14f') + R(64, 98, 8, 4, '#4bbd5c') + R(57, 94, 8, 4, '#4bbd5c');
  s += R(50, 128, 26, 4, '#c9714b') + R(52, 132, 22, 18, '#b5603d');

  // cat
  s += R(300, 158, 8, 3, '#e8a15a') + R(298, 154, 3, 7, '#e8a15a') + R(306, 160, 28, 10, '#e8a15a') + R(306, 166, 28, 4, '#c97f3a');
  s += R(334, 156, 12, 12, '#e8a15a') + R(334, 153, 3, 3, '#e8a15a') + R(343, 153, 3, 3, '#e8a15a') + R(338, 161, 4, 1, '#3b2616') + R(334, 168, 8, 2, '#c97f3a');
  s += `<text x="352" y="152" font-size="8" fill="#9a96b4">z${blink('0;1;0', '3s')}</text>`;

  s += T(392, 196, `github.com/${d.login}`, `font-size="5" text-anchor="end" fill="#fff" fill-opacity=".35"`);
  return svg(800, 400, s, 400, 200);
}

function about(d) {
  const W = 800, H = 140;
  const hue = hash(d.login) % 360;
  let s = card(W, H) + heading('ABOUT');
  s += T(24, 72, d.name, `fill="${C.text}" font-size="24" font-weight="700"`);
  s += T(24, 96, cut(cfg.tagline || d.bio || 'Hello, world.', 70), `fill="${C.dim}" font-size="13"`);
  s += T(24, 120, `${fmt(d.followers)} followers · ${fmt(d.repoCount)} repositories · ★ ${fmt(d.stars)} stars`, `fill="${C.dim}" font-size="11"`);
  s += R(W - 24 - 70, 24, 70, 70, '#efe6dc') + R(W - 24 - 66, 28, 62, 62, '#27232a');
  s += identicon(d.login, W - 24 - 63, 31, 56, `hsl(${hue} 60% 62%)`, '#efe6dc');
  return svg(W, H, s);
}

function stats(d) {
  const W = 800, H = 76;
  const items = [[fmt(d.commits), 'COMMITS'], [fmt(d.prs), 'PULL REQS'], [fmt(d.stars), 'STARS'], [d.best + 'D', 'BEST STREAK']];
  let s = card(W, H);
  items.forEach(([v, l], i) => {
    const x = 28 + i * 190;
    s += T(x, 42, v, `fill="${C.text}" font-size="28" font-weight="700"`) + T(x, 62, l, `fill="${C.dim}" font-size="11" letter-spacing="2"`);
  });
  return svg(W, H, s);
}

function projects(d) {
  const W = 800, cw = 392, ch = 92, rows = Math.ceil(d.projects.length / 2), H = 52 + rows * (ch + 8);
  let s = heading('PROJECTS') + `<line x1="150" y1="30" x2="${W - 2}" y2="30" stroke="${C.accent}" stroke-opacity=".45" stroke-dasharray="2 4"/>`;
  d.projects.forEach((p, i) => {
    const x = 1 + (i % 2) * (cw + 14), y = 52 + Math.floor(i / 2) * (ch + 8);
    s += `<rect x="${x}" y="${y}" width="${cw}" height="${ch}" rx="8" fill="${C.card}" stroke="${C.line}"/>`;
    s += identicon(p.name, x + 14, y + 16, 49, lum(p.color) > 0.75 ? '#2a2230' : '#f1e3c0', p.color);
    s += T(x + 78, y + 32, p.name, `fill="${C.text}" font-size="13" font-weight="700"`);
    s += T(x + 78, y + 52, cut(p.desc, 38), `fill="${C.dim}" font-size="11"`);
    s += T(x + 78, y + 78, `★ ${fmt(p.stars)}`, `fill="${C.accent}" font-size="11"`);
    if (p.lang) s += R(x + cw - 24 - p.lang.length * 6.6 - 12, y + 70, 8, 8, p.color) + T(x + cw - 16, y + 78, p.lang, `fill="${C.dim}" font-size="11" text-anchor="end"`);
  });
  return svg(W, H, s);
}

function activity(d) {
  const W = 800, H = 188, pitch = 13, cell = 10;
  const weeks = d.weeks.slice(-WEEKS);
  const max = Math.max(1, ...weeks.flatMap((w) => w.contributionDays.map((x) => x.contributionCount)));
  const today = new Date().toISOString().slice(0, 10);
  let s = card(W, H) + heading('ACTIVITY');
  weeks.forEach((w, wi) => w.contributionDays.forEach((day) => {
    const row = new Date(day.date + 'T00:00:00Z').getUTCDay();
    const lvl = day.contributionCount === 0 ? 0 : Math.ceil((day.contributionCount / max) * 4);
    s += day.date === today
      ? RA(24 + wi * pitch, 56 + row * pitch, cell, cell, C.heat[lvl], blink('1;.35;1', '1.6s'))
      : R(24 + wi * pitch, 56 + row * pitch, cell, cell, C.heat[lvl]);
  }));
  const rx = 24 + WEEKS * pitch + 56;
  [['CURRENT STREAK', `${d.cur} day${d.cur === 1 ? '' : 's'}`], ['BEST STREAK', `${d.best} day${d.best === 1 ? '' : 's'}`], ['THIS YEAR', fmt(d.total)]]
    .forEach(([l, v], i) => (s += T(rx, 62 + i * 40, l, `fill="${C.dim}" font-size="9" letter-spacing="2"`) + T(rx, 82 + i * 40, v, `fill="${C.text}" font-size="16" font-weight="700"`)));
  return svg(W, H, s);
}

function languages(d) {
  const W = 800, rowH = 38, H = 62 + d.langs.length * rowH + 22;
  const maxPct = Math.max(1, ...d.langs.map((l) => l.pct));
  const x0 = 190, track = 520;
  let s = `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset=".6" stop-color="${C.card}"/><stop offset="1" stop-color="#3d4b2b"/></linearGradient></defs>`;
  s += `<rect x="1" y="1" width="${W - 2}" height="${H - 2}" rx="8" fill="url(#g)" stroke="${C.line}"/>` + heading('LANGUAGES');
  for (let x = 20; x < W - 20; x += 14) {
    const h = 8 + ((x * 7) % 11), lean = ((x * 13) % 7) - 3;
    s += `<path d="M${x} ${H - 3} q${lean / 2} ${-h / 2} ${lean} ${-h}" stroke="#5e8f3f" stroke-width="2" fill="none" stroke-linecap="round" opacity=".7"/>`;
  }
  d.langs.forEach((l, i) => {
    const y = 56 + i * rowH, ink = lum(l.color) > 0.6 ? '#1b1b1f' : '#fff';
    s += `<rect x="28" y="${y}" width="22" height="22" rx="5" fill="${l.color}"/>` + T(39, y + 15, abbr(l.name), `text-anchor="middle" font-size="9" font-weight="700" fill="${ink}"`);
    s += T(62, y + 16, l.name, `fill="${C.text}" font-size="13" font-weight="700"`);
    s += `<rect x="${x0}" y="${y + 5}" width="${track}" height="12" rx="6" fill="${C.track}"/>`;
    s += `<rect x="${x0}" y="${y + 5}" width="${Math.max(12, (l.pct / maxPct) * track)}" height="12" rx="6" fill="${l.color}"/>`;
    s += T(W - 24, y + 16, l.pct + '%', `text-anchor="end" fill="${C.dim}" font-size="11"`);
  });
  return svg(W, H, s);
}

/* ---------- run ---------- */
const d = DEMO ? loadDemo() : await loadLive();
await mkdir(new URL('../assets/', import.meta.url), { recursive: true });
const files = { hero, about, stats, projects, activity, languages };
for (const [name, fn] of Object.entries(files)) await writeFile(new URL(`../assets/${name}.svg`, import.meta.url), fn(d));
console.log(`Wrote ${Object.keys(files).length} cards for ${d.login}${DEMO ? ' (demo data)' : ''}`);

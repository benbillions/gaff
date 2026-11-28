/* store.js – the editor's "server", running in the browser instead.
   Used automatically when there's no Python server (e.g. on GitHub Pages).
   Answers the same /api/... requests as app/server.py, keeping drafts
   and built editions in this browser's storage. */
(function (root) {
  'use strict';
  const G = root.Gaff;
  const NAME = /^\d{4}-\d{2}-\d{2}$/;
  const K = {
    draft: d => `gaff.draft.${d}`,
    edition: d => `gaff.edition.${d}`,
  };

  /* ---------------- storage (falls back to memory if the browser blocks it) ---------------- */

  const memory = new Map();
  function storage() { try { return root.localStorage || null; } catch { return null; } }
  function getItem(k) {
    const s = storage();
    try { if (s) return s.getItem(k); } catch { /* blocked */ }
    return memory.has(k) ? memory.get(k) : null;
  }
  function keys(prefix) {
    const out = new Set([...memory.keys()].filter(k => k.startsWith(prefix)));
    const s = storage();
    try { if (s) for (let i = 0; i < s.length; i++) { const k = s.key(i); if (k && k.startsWith(prefix)) out.add(k); } } catch { /* blocked */ }
    return [...out];
  }
  const isQuota = e => e && (e.name === 'QuotaExceededError' || e.code === 22 || e.code === 1014);
  function setItem(k, v) {
    const s = storage();
    if (!s) { memory.set(k, v); return; }
    try { s.setItem(k, v); } catch (e) {
      if (!isQuota(e)) { memory.set(k, v); return; }
      throw new Error('This browser’s storage is full.');
    }
  }
  // Earlier versions used to be kept too; nothing can open them now, so free their space.
  for (const k of keys('gaff.backups.')) { try { storage().removeItem(k); } catch { /* blocked */ } }
  function readJSON(k, fallback) {
    const raw = getItem(k);
    if (raw == null) return fallback;
    try { return JSON.parse(raw); } catch { return fallback; }
  }

  /* ---------------- drafts and editions ---------------- */

  const dates = prefix => keys(prefix).map(k => k.slice(prefix.length)).filter(d => NAME.test(d)).sort().reverse();
  function dateName(ui) {
    const name = String((ui && ui.date) || '');
    if (!NAME.test(name)) throw new G.EditionError('Set the edition date first');
    return name;
  }

  function saveDraft(ui) {
    const name = dateName(ui);
    setItem(K.draft(name), JSON.stringify(ui));
    return 'this browser';
  }

  // Everything saved here, newest first; a draft wins over a built copy of the same date.
  function saved() {
    const byDate = new Map();
    for (const d of dates('gaff.edition.')) { const e = readJSON(K.edition(d), null); if (e && e.ui) byDate.set(d, e.ui); }
    for (const d of dates('gaff.draft.')) { const u = readJSON(K.draft(d), null); if (u) byDate.set(d, u); }
    return [...byDate.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1));
  }

  function scaffold(dateStr) {
    let t = dateStr ? G.parseDate(dateStr) : null;
    if (dateStr && t === null) throw new G.EditionError(`Invalid date: ${dateStr}`);
    const all = saved();
    if (t === null) t = all.length ? G.parseDate(all[0][0]) + 7 * G.DAY : G.nextFriday(G.todayUTC());
    const prev = all.find(([d]) => G.parseDate(d) < t);
    const prevUi = prev ? prev[1] : {};
    const ed = { date: G.isoDate(t), previous_edition: prevUi.posted_url || '' };
    for (const key of G.SECTION_KEYS) ed[key] = { author: (prevUi[key] && prevUi[key].author) || G.DEFAULT_AUTHORS[key] };
    return G.toUi(ed);
  }

  // The gaff being made now: the next Friday (today, if it's a Friday) that hasn't been built yet.
  function currentFriday() {
    let t = G.nextFriday(G.todayUTC());
    while (getItem(K.edition(G.isoDate(t))) != null) t += 7 * G.DAY;
    return G.isoDate(t);
  }

  // What the editor opens on: this week's draft, or a fresh one for this week's Friday.
  function latest() {
    const d = currentFriday();
    return readJSON(K.draft(d), null) || scaffold(d);
  }

  function build(ui) {
    const name = dateName(ui);
    const ed = G.fromUi(ui);
    let md;
    try {
      md = G.render(ed);
    } catch (e) {
      if (!(e instanceof G.EditionError)) throw e;
      const { warnings } = G.renderParts(ed, false);
      return { ok: false, errors: warnings.length ? warnings : [e.message] };
    }
    setItem(K.edition(name), JSON.stringify({ ui, markdown: md, built: new Date().toISOString() }));
    saveDraft(ui);
    return { ok: true, title: G.threadTitle(ed), markdown: md, files: [], browser: true };
  }

  // Gaffs already on the community (see published() in app/server.py). Newest first.
  function published() {
    const found = new Map();
    const add = (d, u) => { if (d && /^https?:\/\//.test(String(u || '')) && !found.has(d)) found.set(d, u); };
    for (const d of dates('gaff.edition.')) { const e = readJSON(K.edition(d), null); add(d, e && e.ui && e.ui.posted_url); }
    for (const d of dates('gaff.draft.')) {
      const u = readJSON(K.draft(d), null) || {};
      add(d, u.posted_url);
      add(G.isoDate(G.parseDate(d) - 7 * G.DAY), u.previous_edition);
    }
    return [...found.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([date, url]) => ({ date, url }));
  }

  const meta = () => ({
    authors: G.DEFAULT_AUTHORS,
    avatars: Object.fromEntries(Object.entries(G.AVATARS).map(([k, v]) => [String(k), v])),
    images: G.IMAGES,
    defaults: { say_hello_intro: G.SAY_HELLO_INTRO, say_hello_outro: G.SAY_HELLO_OUTRO, giffgaffiversary_intro: G.GIFFGAFFIVERSARY_INTRO },
    labels: G.SECTION_LABELS,
    published: published(),
    mode: 'browser',
  });

  /* ---------------- the same requests app/server.py answers ---------------- */

  async function api(path, body) {
    const url = new URL(path, 'http://local');
    const q = Object.fromEntries(url.searchParams.entries());
    try {
      switch (url.pathname) {
        case '/api/meta': return meta();
        case '/api/latest': return latest();
        case '/api/new': return scaffold(q.date || null);
        case '/api/render': return G.renderUi(body || {}, false);
        case '/api/draft': return { saved: saveDraft(body || {}) };
        case '/api/build': return build(body || {});
        default: throw new Error('not found');
      }
    } catch (e) {
      throw new Error(e.message);
    }
  }

  root.GaffStore = { api };
})(typeof window !== 'undefined' ? window : globalThis);

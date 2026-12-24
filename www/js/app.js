(async function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const D = TalmudDiff;

  const state = {
    db: null, masechtot: [], masechet: null, pages: [], page: null,
    sections: [], section: null, witnesses: [], witness: null,
    fontScale: 1, wordMode: false, readMode: false, hideAbbrev: true, onlyChanged: false, theme: 'parchment',
    font: '', wTypes: { print: true, ms: true, frag: true },
    find: '', findTerms: [], findHits: []
  };

  // ---------- local storage ----------
  function lsGet(k, def) { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? def : v; } catch (e) { return def; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

  // ---------- settings persistence ----------
  const FONTS = {
    '': "'Noto Serif Hebrew','Frank Ruhl Libre','David Libre','Times New Roman',serif",
    frank: "'Frank Ruhl Libre',serif",
    david: "'David Libre',serif",
    notoserif: "'Noto Serif Hebrew',serif",
    notosans: "'Noto Sans Hebrew',sans-serif"
  };
  function loadPrefs() {
    const p = lsGet('tf_prefs', {});
    Object.assign(state, p, { wTypes: Object.assign({}, state.wTypes, p.wTypes) });
  }
  function savePrefs() {
    const { fontScale, wordMode, readMode, hideAbbrev, onlyChanged, theme, font, wTypes } = state;
    lsSet('tf_prefs', { fontScale, wordMode, readMode, hideAbbrev, onlyChanged, theme, font, wTypes });
  }
  function applyPrefs() {
    document.body.className = 'theme-' + state.theme;
    document.documentElement.style.setProperty('--font-scale', state.fontScale);
    document.documentElement.style.setProperty('--text-font', FONTS[state.font] || FONTS['']);
    $('fontSizeLabel').textContent = Math.round(state.fontScale * 100) + '%';
    $('fontSelect').value = state.font in FONTS ? state.font : '';
    $('toggleWordMode').checked = state.wordMode;
    $('toggleReadMode').checked = state.readMode;
    $('toggleHideAbbrev').checked = state.hideAbbrev;
    $('toggleOnlyChanged').checked = state.onlyChanged;
    document.querySelectorAll('#themeSwitch button').forEach((b) =>
      b.classList.toggle('active', b.dataset.theme === state.theme));
    document.querySelectorAll('#typeSwitch button').forEach((b) =>
      b.classList.toggle('active', !!state.wTypes[b.dataset.type]));
  }

  // ---------- DB ----------
  function q(sql, params = []) {
    const stmt = state.db.prepare(sql);
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    return rows;
  }

  // ---- device-stored database (IndexedDB) ----
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('tf-store', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function kvGet(k) {
    const d = await idb();
    return new Promise((res, rej) => { const r = d.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  }
  async function kvSet(k, v) {
    const d = await idb();
    return new Promise((res, rej) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => res(); t.onerror = () => rej(t.error); });
  }

  const isSqlite = (u8) => new TextDecoder().decode(u8.slice(0, 15)) === 'SQLite format 3';

  function showImport(msg) {
    $('loadingScreen').hidden = false;
    $('loadingScreen').classList.add('waiting');
    $('loadingText').textContent = msg;
    $('importBox').hidden = false;
  }

  async function loadBytes() {
    const saved = await kvGet('db').catch(() => null);
    if (saved && saved.blob) {
      state.dbSource = 'נבחר מהמכשיר: ' + saved.name;
      return new Uint8Array(await saved.blob.arrayBuffer());
    }
    try { // optional bundled copy (only if the APK was built with one)
      const r = await fetch('assets/talmud.db');
      if (r.ok) {
        const u = new Uint8Array(await r.arrayBuffer());
        if (isSqlite(u)) { state.dbSource = 'מובנה באפליקציה'; return u; }
      }
    } catch (e) {}
    return null;
  }

  async function importFile(file) {
    if (!file) return;
    const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    if (!isSqlite(head)) {
      showImport('הקובץ שנבחר אינו מסד SQLite. אם הורדתם ZIP — חלצו אותו ובחרו את talmud.db.');
      return;
    }
    $('importBox').hidden = true;
    $('loadingScreen').hidden = false;
    $('loadingScreen').classList.remove('waiting');
    $('loadingText').textContent = 'שומר את המאגר באפליקציה…';
    try {
      await kvSet('db', { blob: file.slice(0, file.size), name: file.name, size: file.size, ts: Date.now() });
    } catch (e) {
      showImport('השמירה נכשלה (אין מספיק מקום פנוי?): ' + e.message);
      return;
    }
    location.reload();
  }

  // ---------- small helpers ----------
  const shortName = (n) => String(n || '').replace(/^מסכת\s*/, '').trim();
  const repId = () => { const r = state.witnesses.find((w) => w.position === 0) || state.witnesses[0]; return r && r.id; };
  const witnessName = (id) => { const w = state.witnesses.find((x) => x.id === id); return w ? w.name : ''; };

  // print = Hebrew name with a year in parentheses (שונצינו (רמ"ד...)), fragment = Latin-script shelfmark (Genizah etc.)
  const typeCache = new Map();
  function witnessType(name) {
    if (typeCache.has(name)) return typeCache.get(name);
    const m = /\(([^)]+)\)/.exec(name);
    const t = m && /[א-ת]/.test(m[1]) && /["'״׳”]/.test(m[1]) ? 'print' : /[A-Za-z]/.test(name) ? 'frag' : 'ms';
    typeCache.set(name, t);
    return t;
  }
  const typeShown = (w) => w.position === 0 || state.wTypes[witnessType(w.name)] !== false;

  let toastTimer;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 1900);
  }

  // ---------- drawer ----------
  function openDrawer() { $('drawer').classList.add('open'); $('drawerScrim').classList.add('open'); }
  function closeDrawer() { $('drawer').classList.remove('open'); $('drawerScrim').classList.remove('open'); }
  function showCol(name) {
    $('colMasechtot').hidden = name !== 'm';
    $('colPages').hidden = name !== 'p';
    $('colBookmarks').hidden = name !== 'b';
    $('colRecent').hidden = name !== 'r';
    const tab = name === 'p' ? 'm' : name;
    document.querySelectorAll('#drawerTabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    if (name === 'b') renderPlaces('listBookmarks', lsGet('tf_bookmarks', []), true);
    if (name === 'r') renderPlaces('listRecent', lsGet('tf_recent', []), false);
  }

  // ---- quick navigation: "ברכות סא", "ב"ק לז:", "סא ע"ב" (current masechet) ----
  const ACRONYMS = { 'ר"ה': 'ראש השנה', 'מו"ק': 'מועד קטן', 'ב"ק': 'בבא קמא', 'ב"מ': 'בבא מציעא', 'ב"ב': 'בבא בתרא', 'ע"ז': 'עבודה זרה' };
  const HEB = { 'א': 1, 'ב': 2, 'ג': 3, 'ד': 4, 'ה': 5, 'ו': 6, 'ז': 7, 'ח': 8, 'ט': 9, 'י': 10, 'כ': 20, 'ך': 20, 'ל': 30, 'מ': 40, 'ם': 40, 'נ': 50, 'ן': 50, 'ס': 60, 'ע': 70, 'פ': 80, 'ף': 80, 'צ': 90, 'ץ': 90, 'ק': 100, 'ר': 200, 'ש': 300, 'ת': 400 };
  const quotesToAscii = (s) => s.replace(/[״”“]/g, '"').replace(/[׳’‘]/g, "'");
  const stripQuotes = (s) => s.replace(/["']/g, '').trim();
  function gematria(s) {
    let n = 0;
    for (const ch of s) { if (!HEB[ch]) return 0; n += HEB[ch]; }
    return n;
  }
  function pageMatches(label, query) {
    const a = stripQuotes(quotesToAscii(label)), b = stripQuotes(query);
    if (a === b) return true;
    const va = gematria(a);
    return !!va && (va === gematria(b) || (/^\d+$/.test(b) && va === +b));
  }
  function masechetMatches(m, query) {
    const name = shortName(m.name);
    if (ACRONYMS[query] && name.includes(ACRONYMS[query])) return true;
    return name === query || name.startsWith(query);
  }
  function parsePage(rest) {
    if (!rest.length) return null;
    let s = rest.join(' ').replace(/^דף\s*/, '').trim(), amud = null;
    let m;
    if ((m = /\s+(?:ע"?|עמוד\s*)([אב])$/.exec(s))) { amud = m[1]; s = s.slice(0, m.index); }
    else if ((m = /\s+([אב])$/.exec(s)) && rest.length === 2) { amud = m[1]; s = s.slice(0, m.index); }
    else if ((m = /([.:])$/.exec(s))) { amud = m[1] === '.' ? 'א' : 'ב'; s = s.slice(0, -1); }
    s = stripQuotes(s);
    return s ? { page: s, amud } : null;
  }
  function parseNav(raw) {
    const t = quotesToAscii(raw).replace(/^מסכת\s+/, '').split(/\s+/).filter(Boolean);
    if (!t.length) return null;
    for (let k = t.length; k >= 1; k--) {
      const ms = state.masechtot.filter((m) => masechetMatches(m, t.slice(0, k).join(' ')));
      if (ms.length) return { ms, page: parsePage(t.slice(k)) };
    }
    if (state.masechet) { const page = parsePage(t); if (page) return { ms: [state.masechet], page }; }
    return { ms: [], page: null };
  }
  function findNavTarget(raw) {
    const r = parseNav(raw);
    if (!r || !r.page || !r.ms.length) return null;
    const m = r.ms[0];
    const p = q('SELECT id, page_label FROM pages WHERE masechet_id = ? ORDER BY id', [m.id]).find((x) => pageMatches(x.page_label, r.page.page));
    return p ? { m, p, amud: r.page.amud } : null;
  }
  function goToTarget(t) {
    $('searchBox').value = '';
    selectMasechet(t.m, false);
    selectPage(state.pages.find((x) => x.id === t.p.id), { amud: t.amud });
  }

  function renderMasechtot(filter = '') {
    const list = $('listMasechtot');
    list.innerHTML = '';
    const parsed = filter ? parseNav(filter) : null;
    const target = filter ? findNavTarget(filter) : null;
    if (target) {
      const b = document.createElement('button');
      b.className = 'list-item go-item';
      b.innerHTML = `<span>מעבר ל${esc(shortName(target.m.name))} דף ${esc(target.p.page_label)}${target.amud ? ' ע"' + target.amud : ''}</span><span class="chevron">›</span>`;
      b.onclick = () => goToTarget(target);
      list.appendChild(b);
    }
    const shown = parsed && parsed.ms.length ? parsed.ms : state.masechtot.filter((m) => !filter || (m.name || '').includes(filter.trim()));
    shown.forEach((m) => {
      const b = document.createElement('button');
      b.className = 'list-item' + (state.masechet && state.masechet.id === m.id ? ' active' : '');
      b.innerHTML = `<span>${esc(m.name)}</span><span class="chevron">›</span>`;
      b.onclick = () => selectMasechet(m);
      list.appendChild(b);
    });
    if (!list.children.length) list.innerHTML = '<p class="list-empty">לא נמצא. נסו למשל: ברכות סא, ב"ק לז:</p>';
  }

  // ---- bookmarks & recent places ----
  function placeInfo(it) {
    const m = state.masechtot.find((x) => x.id === it.m);
    const p = q('SELECT page_label FROM pages WHERE id = ?', [it.p])[0];
    if (!m || !p) return null;
    const s = it.s ? q('SELECT section_label FROM sections WHERE id = ?', [it.s])[0] : null;
    const w = it.w ? q('SELECT name FROM witnesses WHERE id = ?', [it.w])[0] : null;
    return { title: `${shortName(m.name)} ${p.page_label}`, sub: [s && s.section_label, w && w.name].filter(Boolean).join(' · '), m };
  }
  function renderPlaces(listId, items, removable) {
    const list = $(listId);
    list.innerHTML = '';
    items.forEach((it, idx) => {
      const info = placeInfo(it);
      if (!info) return;
      const row = document.createElement('div');
      row.className = 'place-row';
      const b = document.createElement('button');
      b.className = 'list-item place';
      b.innerHTML = `<span class="place-main"><span>${esc(info.title)}</span><small>${esc(info.sub)}</small></span>`;
      b.onclick = () => goToPlace(it);
      row.appendChild(b);
      if (removable) {
        const x = document.createElement('button');
        x.className = 'icon-btn small place-del';
        x.setAttribute('aria-label', 'מחיקת סימנייה');
        x.textContent = '✕';
        x.onclick = () => { const all = lsGet('tf_bookmarks', []); all.splice(idx, 1); lsSet('tf_bookmarks', all); showCol('b'); updateActions(); };
        row.appendChild(x);
      }
      list.appendChild(row);
    });
    if (!list.children.length) {
      list.innerHTML = `<p class="list-empty">${removable ? 'אין סימניות עדיין. לסימון מקום לחצו על ☆ מעל הטקסט.' : 'עוד לא נפתחו דפים.'}</p>`;
    }
  }
  function goToPlace(it) {
    const m = state.masechtot.find((x) => x.id === it.m);
    if (!m) return;
    selectMasechet(m, false);
    const p = state.pages.find((x) => x.id === it.p);
    if (!p) return;
    if (it.w) state.witness = it.w;
    selectPage(p, { sectionId: it.s });
  }
  function addRecent() {
    if (!state.masechet || !state.page) return;
    const it = { m: state.masechet.id, p: state.page.id, s: state.section && state.section.id };
    const list = lsGet('tf_recent', []).filter((x) => x.p !== it.p);
    list.unshift(it);
    lsSet('tf_recent', list.slice(0, 10));
  }
  const bookmarkIndex = () => lsGet('tf_bookmarks', []).findIndex((b) =>
    state.page && b.p === state.page.id && (b.s || null) === ((state.section && state.section.id) || null));
  function toggleBookmark() {
    if (!state.page) return;
    const all = lsGet('tf_bookmarks', []);
    const i = bookmarkIndex();
    if (i >= 0) { all.splice(i, 1); toast('הסימנייה הוסרה'); }
    else {
      all.unshift({ m: state.masechet.id, p: state.page.id, s: state.section && state.section.id, w: state.wordMode ? null : state.witness, ts: Date.now() });
      toast('נוספה סימנייה');
    }
    lsSet('tf_bookmarks', all);
    updateActions();
  }

  function selectMasechet(m, showList = true) {
    state.masechet = m;
    state.pages = q('SELECT id, page_label FROM pages WHERE masechet_id = ? ORDER BY id', [m.id]);
    // witnesses: schema doc suggests masechet_id; fall back to global list
    try {
      state.witnesses = q('SELECT id, name, position FROM witnesses WHERE masechet_id = ? ORDER BY position', [m.id]);
      if (!state.witnesses.length) throw 0;
    } catch (e) {
      state.witnesses = q('SELECT id, name, position FROM witnesses ORDER BY position');
    }
    const list = $('listPages');
    list.innerHTML = '';
    state.pages.forEach((p) => {
      const b = document.createElement('button');
      b.className = 'list-item';
      b.innerHTML = `<span>${esc(p.page_label)}</span><span class="chevron">›</span>`;
      b.onclick = () => selectPage(p);
      list.appendChild(b);
    });
    if (showList) showCol('p');
  }

  // first section of the requested amud; a page's first section may still be the tail of the previous amud ב
  function sectionForAmud(amud) {
    let seenA = false;
    for (const s of state.sections) {
      for (const seg of String(s.section_label).split(';').map((x) => quotesToAscii(x).trim())) {
        if (seg.startsWith('ע"א')) { if (amud === 'א') return s; seenA = true; }
        else if (seg.startsWith('ע"ב') && seenA && amud === 'ב') return s;
      }
    }
    return null;
  }

  function selectPage(p, opts = {}) {
    state.page = p;
    state.sections = q('SELECT id, section_label FROM sections WHERE page_id = ? ORDER BY id', [p.id]);
    state.section = (opts.sectionId && state.sections.find((x) => x.id === opts.sectionId))
      || (opts.amud && sectionForAmud(opts.amud))
      || (opts.last && state.sections[state.sections.length - 1])
      || state.sections[0] || null;
    closeDrawer();
    $('emptyState').hidden = true;
    $('compareView').hidden = false;
    computeFind();
    renderAll();
    addRecent();
    $('mainContent').scrollTop = opts.y || 0;
  }

  // dir: +1 next page, -1 previous; crosses into the next/previous masechet at the ends
  function goPage(dir, opts = {}) {
    if (!state.page) return;
    const i = state.pages.findIndex((x) => x.id === state.page.id);
    if (state.pages[i + dir]) { selectPage(state.pages[i + dir], opts); return true; }
    const mi = state.masechtot.findIndex((m) => m.id === state.masechet.id);
    const m = state.masechtot[mi + dir];
    if (!m) { toast(dir > 0 ? 'זה הדף האחרון' : 'זה הדף הראשון'); return false; }
    selectMasechet(m, false);
    if (!state.pages.length) return false;
    selectPage(dir > 0 ? state.pages[0] : state.pages[state.pages.length - 1], opts);
    toast(m.name);
    return true;
  }

  // dir: +1 next section, -1 previous; continues to the next/previous page
  function stepSection(dir) {
    if (!state.page) return;
    if (state.readMode) { if (goPage(dir)) animatePane(dir); return; }
    const i = state.sections.findIndex((s) => state.section && s.id === state.section.id);
    const next = state.sections[i + dir];
    if (next) {
      state.section = next;
      renderChips(); renderWitnessTabs(); renderText();
      $('mainContent').scrollTop = 0;
    } else if (!goPage(dir, dir < 0 ? { last: true } : {})) return;
    animatePane(dir);
  }
  function animatePane(dir) {
    const pane = $('textPane');
    pane.classList.remove('slide-in-up', 'slide-in-down', 'slide-in-left', 'slide-in-right');
    void pane.offsetWidth;
    pane.classList.add(dir > 0 ? 'slide-in-up' : 'slide-in-down');
  }

  // ---------- compare view ----------
  function renderAll() { updateTitle(); renderChips(); renderWitnessTabs(); renderText(); }

  function updateTitle() {
    $('titleMasechet').textContent = state.masechet ? state.masechet.name : 'נוסחאות התלמוד';
    const sec = !state.readMode && state.section ? ' · ' + state.section.section_label : '';
    $('titleLocation').textContent = state.page ? 'דף ' + state.page.page_label + sec : '';
    const has = !!state.page;
    $('btnPrevPage').disabled = !has;
    $('btnNextPage').disabled = !has;
    $('btnFind').disabled = !has;
  }

  function renderChips() {
    const row = $('sectionChips');
    row.innerHTML = '';
    row.hidden = state.sections.length <= 1 || state.readMode;
    let active = null;
    state.sections.forEach((s, i) => {
      const c = document.createElement('button');
      const on = state.section && s.id === state.section.id;
      c.className = 'chip' + (on ? ' active' : '') + (state.findHits.includes(s.id) ? ' has-hit' : '');
      c.textContent = s.section_label || ('קטע ' + (i + 1));
      c.onclick = () => { state.section = s; renderChips(); renderWitnessTabs(); renderText(); $('mainContent').scrollTop = 0; };
      row.appendChild(c);
      if (on) active = c;
    });
    if (active && !row.hidden) active.scrollIntoView({ inline: 'center', block: 'nearest' });
    updateTitle();
  }

  // Rows with empty content are witnesses that don't cover this section (e.g. a damaged
  // Genizah fragment) — the desktop app hides them too ("הסתר עדי נוסח ריקים").
  function witnessesForSection(sectionId) {
    return q(`SELECT w.id AS wid, w.name, w.position, t.content
              FROM texts t JOIN witnesses w ON w.id = t.witness_id
              WHERE t.section_id = ? AND t.content IS NOT NULL AND trim(t.content) NOT IN ('', 'None')
              ORDER BY w.position`, [sectionId]);
  }

  // The source prefixes some texts with "שינוי סדר" (order change) — a marker, not words of the text.
  const ORDER_MARK = /^\s*שינוי סדר\s+/;
  const splitOrder = (t) => ORDER_MARK.test(t || '') ? { order: true, text: t.replace(ORDER_MARK, '') } : { order: false, text: t || '' };

  // Changed = something would be highlighted (minor differences don't count while they are hidden).
  function isChanged(repContent, content) {
    const cur = splitOrder(content);
    if (cur.order) return true;
    return D.diffWords(splitOrder(repContent).text, cur.text)
      .some((d) => (d.t === 'diff' || d.t === 'add' || d.t === 'miss') && !(state.hideAbbrev && d.minor));
  }
  const currentSections = () => state.readMode ? state.sections : (state.section ? [state.section] : []);

  // Witnesses visible now. With "only changed", keeps the representative + witnesses that differ from it.
  function buildWitnessList() {
    const per = currentSections().map((sec) => witnessesForSection(sec.id).filter(typeShown));
    const ws = new Map();
    per.forEach((rows) => rows.forEach((r) => { if (!ws.has(r.wid)) ws.set(r.wid, { ...r, changed: false }); }));
    if (state.onlyChanged) {
      per.forEach((rows) => {
        const rep = rows.find((r) => r.position === 0) || rows[0];
        if (!rep) return;
        rows.forEach((r) => {
          const w = ws.get(r.wid);
          if (r !== rep && !w.changed && isChanged(rep.content, r.content)) w.changed = true;
        });
      });
    }
    let list = [...ws.values()].sort((a, b) => a.position - b.position);
    if (state.onlyChanged) list = list.filter((w) => w.position === 0 || w.changed);
    return list;
  }

  function renderWitnessTabs() {
    const wrap = $('witnessTabs');
    wrap.innerHTML = '';
    if (state.wordMode) { wrap.hidden = true; state.visible = []; return; }
    wrap.hidden = false;
    const list = buildWitnessList();
    state.visible = list;
    if (!list.some((w) => w.wid === state.witness)) {
      state.witness = list.length ? (list.find((x) => x.position === 0) || list[0]).wid : null;
    }
    let active = null;
    list.forEach((w) => {
      const t = document.createElement('button');
      const on = w.wid === state.witness;
      t.className = 'witness-tab' + (on ? ' active' : '');
      t.innerHTML = esc(w.name) + (w.position === 0 ? '<span class="rep-star">★</span>' : '');
      t.onclick = () => keepPlace(() => { state.witness = w.wid; renderWitnessTabs(); computeFind(); renderChips(); renderText(); });
      wrap.appendChild(t);
      if (on) active = t;
    });
    if (active) active.scrollIntoView({ inline: 'center', block: 'nearest' });
  }

  // ---- keep the reading place when switching witness ----
  // The place is a word, not a scroll height: witnesses differ in length. A word is identified by its row in the
  // section's word table, which is shared by all witnesses.
  let place = null; // { page, sid, row, y (height on screen), top (scrollTop it was restored to) }

  // grid row of a rendered word; null when the section has no word table
  function rowOf(t) {
    const p = t.closest('[data-sec]');
    if (!p) return null;
    if (t.dataset.sw != null) return +t.dataset.sw;
    const rows = sectionWords(+p.dataset.sec).perWit.get(t.dataset.k != null ? +p.dataset.wid : repId());
    const r = rows && rows[+(t.dataset.k != null ? t.dataset.k : t.dataset.r)];
    return r == null ? null : r;
  }

  function currentPlace() {
    const main = $('mainContent');
    if (main.scrollTop <= 1 || !state.page) return null;
    // nothing was scrolled since the last switch: reuse its word, so going through several witnesses doesn't drift
    if (place && place.page === state.page.id && Math.abs(place.top - main.scrollTop) <= 2) return place;
    const bar = $('findBar');
    const top = main.getBoundingClientRect().top + (bar.hidden ? 0 : bar.offsetHeight);
    const words = $('textPane').querySelectorAll('[data-k],[data-r],[data-sw]');
    for (const t of words) {
      const y = t.getBoundingClientRect().top;
      if (y < top) continue;
      const row = rowOf(t);
      if (row != null) return { page: state.page.id, sid: +t.closest('[data-sec]').dataset.sec, row, y };
    }
    return null;
  }

  function restorePlace(a) {
    const main = $('mainContent'), pane = $('textPane');
    let best = null, gap = Infinity;
    pane.querySelectorAll(`[data-sec="${a.sid}"] [data-k],[data-sec="${a.sid}"] [data-r],[data-sec="${a.sid}"] [data-sw]`).forEach((t) => {
      const row = rowOf(t);
      if (row != null && Math.abs(row - a.row) < gap) { best = t; gap = Math.abs(row - a.row); }
    });
    // reading mode, and this witness has no text for the section: stay at the section's heading
    if (!best) best = pane.querySelector(`[data-head="${a.sid}"]`);
    if (!best) return;
    main.scrollTop += best.getBoundingClientRect().top - a.y;
    place = Object.assign({}, a, { top: main.scrollTop });
  }

  function keepPlace(change) {
    const a = currentPlace();
    change();
    if (a) restorePlace(a);
    saveLast();
  }

  // dir: +1 = next witness (its tab is to the left), -1 = previous
  function switchWitness(dir) {
    const list = state.visible || [];
    if (state.wordMode || list.length < 2) return;
    let i = list.findIndex((w) => w.wid === state.witness);
    i = (i + dir + list.length) % list.length;
    keepPlace(() => {
      state.witness = list[i].wid;
      renderWitnessTabs();
      computeFind();
      renderChips();
      renderText();
    });
    const pane = $('textPane');
    pane.classList.remove('slide-in-left', 'slide-in-right', 'slide-in-up', 'slide-in-down');
    void pane.offsetWidth;
    pane.classList.add(dir > 0 ? 'slide-in-left' : 'slide-in-right');
  }

  const isHit = (w) => state.findTerms.length && state.findTerms.some((t) => D.norm(w).includes(t));

  // ---- places where the synopsis on the source site ("הכי גרסינן") shows the text wrongly ----
  // Optional table in talmud.db; databases without it simply have no notes.
  let hasNotes = null;
  const noteCache = new Map();
  function siteNotes(sid) {
    if (hasNotes === null) hasNotes = q("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'site_display_notes'").length > 0;
    if (!hasNotes) return [];
    if (!noteCache.has(sid)) {
      if (noteCache.size > 300) noteCache.clear();
      noteCache.set(sid, q('SELECT witness_id AS wid, token_index AS k, shown_on_site AS shown, source_text AS src, corrected FROM site_display_notes WHERE section_id = ?', [sid]));
    }
    return noteCache.get(sid);
  }
  const noteClass = (n) => !n ? '' : n.corrected ? ' site-note' : ' site-note site-open';

  // data-k = index of the token in the witness's own text (matches the word table), data-r = index in the representative
  function renderDiff(rep, cur, isRep, notes = []) {
    const nt = (j) => notes.length ? noteClass(notes.find((n) => n.k === j + off)) : '';
    const c = splitOrder(cur);
    const off = c.order ? 2 : 0; // the marker's two words are part of the word table
    const badge = c.order ? '<span class="order-mark">שינוי סדר</span> ' : '';
    const hit = (w) => isHit(w) ? ' hit' : '';
    if (isRep) return badge + D.tokens(c.text).map((w, j) => `<span class="t${hit(w)}${nt(j)}" data-k="${j + off}">${esc(w)}</span>`).join(' ');
    return badge + D.diffWords(splitOrder(rep).text, c.text).map((d) => {
      const at = d.j != null ? `data-k="${d.j + off}"` : `data-r="${d.i}"`;
      const mn = d.minor ? ' w-minor' : '';
      const sn = d.j != null ? nt(d.j) : '';
      if (d.t === 'eq') return `<span class="t${hit(d.w)}${sn}" ${at}>${esc(d.w)}</span>`;
      if (d.t === 'gap') return `<span class="t w-gap${sn}" ${at}>${esc(d.w)}</span>`;
      if (d.t === 'add') return `<span class="t w w-add${hit(d.w)}${sn}" ${at}>${esc(d.w)}</span>`;
      if (d.t === 'miss') return `<span class="t w w-miss${hit(d.w)}" ${at}>${esc(d.w)}</span>`;
      return `<span class="t w w-diff${mn}${hit(d.w) || hit(d.was)}${sn}" ${at} title="${esc(d.was)}">${esc(d.w)}</span>`;
    }).join(' ');
  }

  // ---- remember last position ----
  function saveLast() {
    if (!state.masechet || !state.page) return;
    lsSet('tf_last', {
      m: state.masechet.id, p: state.page.id, s: state.section && state.section.id,
      w: state.witness, y: $('mainContent').scrollTop
    });
  }
  function restoreLast() {
    try {
      const last = lsGet('tf_last', null);
      if (!last) return;
      const m = state.masechtot.find((x) => x.id === last.m);
      if (!m) return;
      selectMasechet(m, false);
      const p = state.pages.find((x) => x.id === last.p);
      if (!p) return;
      state.witness = last.w || null;
      selectPage(p, { sectionId: last.s, y: last.y });
    } catch (e) { console.error('restore failed', e); }
  }

  function renderText() {
    renderTextInner();
    $('legendSite').hidden = !$('textPane').querySelector('.site-note');
    updateActions();
    saveLast();
  }
  function renderTextInner() {
    const pane = $('textPane');
    pane.className = 'text-pane' + (state.hideAbbrev ? ' hide-abbrev' : '');
    if (state.wordMode) return renderWordMode();
    let html = '';
    currentSections().forEach((s) => {
      const rows = witnessesForSection(s.id);
      const rep = rows.find((r) => r.position === 0) || rows[0];
      if (!rep) return;
      const cur = rows.find((r) => r.wid === state.witness);
      if (state.readMode) html += `<div class="section-heading" data-head="${s.id}">${esc(s.section_label)}</div>`;
      // the selected witness doesn't cover this section — say so instead of showing the representative text as if it were its text
      if (!cur) { html += '<p class="no-text">אין בעד נוסח זה טקסט לקטע הזה.</p>'; return; }
      html += `<p data-sec="${s.id}" data-wid="${cur.wid}">${renderDiff(rep.content, cur.content, cur === rep, siteNotes(s.id).filter((n) => n.wid === cur.wid))}</p>`;
    });
    if (state.onlyChanged && state.visible && state.visible.length === 1 && html) {
      html = '<div class="no-change">בקטע הזה אין נוסחאות שונות מהנוסח המייצג.</div>' + html;
    }
    pane.innerHTML = (html || '<p>אין טקסט לקטע זה.</p>') + sectionNavHtml();
  }

  function sectionNavHtml() {
    if (state.readMode) {
      return '<div class="sec-nav"><button data-nav="-1">› הדף הקודם</button><button data-nav="1">הדף הבא ‹</button></div>';
    }
    const i = state.sections.findIndex((s) => state.section && s.id === state.section.id);
    return `<div class="sec-nav"><button data-nav="-1">› הקודם</button><span>קטע ${i + 1} מתוך ${state.sections.length}</span><button data-nav="1">הבא ‹</button></div>`;
  }

  // ---- word table of a section: grid[i] = Map(witness id → word), perWit = witness id → its grid indexes in order ----
  const wordCache = new Map();
  function sectionWords(sid) {
    if (wordCache.has(sid)) return wordCache.get(sid);
    let rows = [];
    try {
      rows = q(`SELECT sw.id AS swid, swt.witness_id AS wid, wd.word
                FROM sections_words sw
                JOIN sections_words_texts swt ON swt.sections_word_id = sw.id
                JOIN words wd ON wd.id = swt.word_id
                WHERE sw.section_id = ? ORDER BY sw.id`, [sid]);
    } catch (e) {}
    const grid = [], perWit = new Map();
    let last = null;
    rows.forEach((r) => {
      if (r.swid !== last) { grid.push(new Map()); last = r.swid; }
      const idx = grid.length - 1;
      grid[idx].set(r.wid, r.word);
      if (!perWit.has(r.wid)) perWit.set(r.wid, []);
      perWit.get(r.wid).push(idx);
    });
    if (wordCache.size > 60) wordCache.clear();
    const data = { grid, perWit };
    wordCache.set(sid, data);
    return data;
  }
  const bare = (w) => String(w || '').replace(/[‎‏]/g, '');

  function renderWordMode() {
    const pane = $('textPane');
    pane.classList.add('word-mode');
    if (!state.section) { pane.innerHTML = ''; return; }
    const sid = state.section.id;
    const { grid, perWit } = sectionWords(sid);
    if (!grid.length) { pane.innerHTML = '<p>אין נתוני מילים לקטע זה.</p>' + sectionNavHtml(); return; }
    const rid = repId();
    const shown = new Set(witnessesForSection(sid).filter(typeShown).map((w) => w.wid));
    const noted = new Map(); // grid row → note, for the witnesses on display
    siteNotes(sid).forEach((n) => { const r = perWit.get(n.wid); if (r && shown.has(n.wid)) noted.set(r[n.k], n); });
    let html = '';
    grid.forEach((g, idx) => {
      const base = g.get(rid);
      const variants = new Map();
      g.forEach((word, wid) => {
        if (!shown.has(wid)) return;
        let k = word;
        if (base != null && word !== base && (D.norm(word) === D.norm(base) || (state.hideAbbrev && D.isMinor(word, base)))) k = base;
        if (!variants.has(k)) variants.set(k, []);
        variants.get(k).push(witnessName(wid));
      });
      if (!variants.size) return;
      const hit = (base != null && isHit(base) ? ' hit' : '') + noteClass(noted.get(idx));
      if (base == null) {
        html += `<span class="t w w-add${hit}" data-sw="${idx}">${esc([...variants.keys()].join(' | '))}</span> `;
      } else if (variants.size === 1) {
        html += `<span class="t${hit}" data-sw="${idx}">${esc(base)}</span> `;
      } else {
        const parts = [...variants.entries()].map(([w, names]) =>
          `<span class="w ${w === base ? '' : 'w-diff'}" title="${esc(names.join(', '))}">${esc(w)}</span>`);
        html += `<span class="w-group t${hit}" data-sw="${idx}">[${parts.join(' | ')}]</span> `;
      }
    });
    pane.innerHTML = `<p data-sec="${sid}">${html}</p>` + sectionNavHtml();
  }

  // ---------- word sheet: one word across all witnesses ----------
  function openWordAt(sid, wid, k, word) {
    const data = sectionWords(sid);
    const list = data.perWit.get(wid);
    if (!list) { toast('אין נתוני מילים לקטע זה'); return; }
    let idx = list[k];
    // the word table normally lines up with the text token by token; if not, look for the same word nearby
    if (idx == null || bare(data.grid[idx].get(wid)) !== bare(word)) {
      let best = -1;
      list.forEach((gi, n) => { if (bare(data.grid[gi].get(wid)) === bare(word) && (best < 0 || Math.abs(n - k) < Math.abs(best - k))) best = n; });
      if (best < 0) { toast('המילה לא נמצאה בטבלת המילים'); return; }
      idx = list[best];
    }
    showWordSheet(sid, idx);
  }

  function contextWords(grid, wid, idx, dir, n) {
    const out = [];
    for (let j = idx + dir; j >= 0 && j < grid.length && out.length < n; j += dir) {
      const w = grid[j].get(wid);
      if (w != null) out.push(w);
    }
    return dir < 0 ? out.reverse() : out;
  }

  const TYPE_LABEL = { print: ['דפוס', 'דפוסים'], ms: ['כ"י', 'כ"י'], frag: ['קטע', 'קטעים'] };
  function countLabel(names) {
    const c = { print: 0, ms: 0, frag: 0 };
    names.forEach((n) => c[witnessType(n)]++);
    return Object.keys(c).filter((k) => c[k]).map((k) => c[k] === 1 ? (k === 'ms' ? 'כ"י אחד' : TYPE_LABEL[k][0] + ' אחד') : `${c[k]} ${TYPE_LABEL[k][1]}`).join(', ');
  }

  // explains, for the word on this row of the word table, what the site shows and what the source transcription has
  function noteHtml(sid, idx, shownIds) {
    const { perWit } = sectionWords(sid);
    return siteNotes(sid).filter((n) => shownIds.has(n.wid) && (perWit.get(n.wid) || [])[n.k] === idx).map((n) =>
      `<div class="ws-site${n.corrected ? '' : ' open'}"><b>${esc(witnessName(n.wid))}</b>: ` + (n.corrected
        ? `באתר "הכי גרסינן" מוצג בטעות <bdi class="ws-bad">${esc(n.shown)}</bdi>. כאן תוקן לפי ההעתקה המקורית: <bdi class="ws-good">${esc(n.src)}</bdi>`
        : `ייתכן שהתצוגה באתר "הכי גרסינן" משובשת. מוצג שם <bdi class="ws-bad">${esc(n.shown)}</bdi>, וכנראה צריך להיות <bdi class="ws-good">${esc(n.src)}</bdi>. טרם אומת, ולכן כאן הושאר כמו באתר.`)
      + '</div>').join('');
  }

  function showWordSheet(sid, idx) {
    const { grid } = sectionWords(sid);
    const rid = repId();
    const base = grid[idx].get(rid);
    const sec = state.sections.find((s) => s.id === sid);
    const ws = witnessesForSection(sid).filter(typeShown);
    const groups = new Map();
    let rowsHtml = '';
    ws.forEach((w) => {
      const word = grid[idx].get(w.wid);
      let cls = 'same';
      if (word == null) cls = base == null ? 'same' : 'absent';
      else if (base == null) cls = 'diff';
      else if (D.norm(word) !== D.norm(base)) cls = D.isMinor(word, base) ? 'minor' : 'diff';
      if (w.position !== 0) {
        const key = cls === 'absent' ? '\u0000' : (cls === 'same' || (cls === 'minor' && state.hideAbbrev)) ? '\u0001' : word;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(w.name);
      }
      const before = contextWords(grid, w.wid, idx, -1, 5).join(' ');
      const after = contextWords(grid, w.wid, idx, 1, 5).join(' ');
      rowsHtml += `<button class="ws-row ws-${cls}" data-wid="${w.wid}">
        <span class="ws-name">${esc(w.name)}${w.position === 0 ? ' <span class="rep-star">★</span>' : ''}</span>
        <span class="ws-ctx"><span class="ctx">${esc(before)}</span> <b class="ws-w">${esc(word == null ? '—' : word)}</b> <span class="ctx">${esc(after)}</span></span>
      </button>`;
    });
    let summary;
    if (!groups.size) summary = 'אין עדי נוסח נוספים לקטע זה.';
    else if (groups.size === 1 && groups.has('\u0001')) summary = 'אין שינוי בכל עדי הנוסח.';
    else {
      summary = [...groups.entries()].sort((a, b) => b[1].length - a[1].length).map(([k, names]) => {
        const who = names.length === 1 && !/[A-Za-z]/.test(names[0]) ? esc(names[0]) : countLabel(names);
        if (k === '\u0000') return `<li>${who}: <b>חסר</b></li>`;
        if (k === '\u0001') return `<li>${who}: כמו הנוסח המייצג</li>`;
        return `<li>${who}: <b>${esc(k)}</b></li>`;
      }).join('');
      summary = `<ul>${summary}</ul>`;
    }
    $('wordSheetBody').innerHTML = `
      <div class="ws-head"><span class="ws-word">${esc(base == null ? grid[idx].values().next().value : base)}</span>
        <span class="ws-loc">${esc(shortName(state.masechet.name))} ${esc(state.page.page_label)} · ${esc(sec ? sec.section_label : '')}</span></div>
      ${noteHtml(sid, idx, new Set(ws.map((w) => w.wid)))}
      <div class="ws-summary">${summary}</div>
      <div class="ws-hint">${state.wordMode ? '' : 'לחיצה על עד נוסח עוברת אליו'}</div>
      <div class="ws-list">${rowsHtml}</div>`;
    openSheet('wordSheet');
  }

  // ---------- find in page ----------
  function computeFind() {
    state.findTerms = D.tokens(state.find).map(D.norm).filter(Boolean);
    if (!state.findTerms.length || !state.page) { state.findHits = []; updateFindBar(); return; }
    const needle = ' ' + state.findTerms.join(' ');
    // a section matches when the representative text or the witness being read has the words
    state.findHits = state.sections.filter((s) => witnessesForSection(s.id)
      .filter((r) => r.position === 0 || (!state.wordMode && r.wid === state.witness))
      .some((r) => (' ' + D.tokens(splitOrder(r.content).text).map(D.norm).join(' ')).includes(needle))
    ).map((s) => s.id);
    updateFindBar();
  }
  function updateFindBar() {
    const n = state.findHits.length;
    let i = -1;
    if (!state.readMode && state.section) i = state.findHits.indexOf(state.section.id);
    $('findCount').textContent = !state.findTerms.length ? '' : !n ? 'לא נמצא' : (i >= 0 ? `${i + 1}/${n}` : `${n} קטעים`);
  }
  function findStep(dir) {
    const hits = state.findHits;
    if (!hits.length) return;
    const order = state.sections.map((s) => s.id);
    if (state.readMode) {
      const heads = hits.map((id) => document.querySelector(`[data-head="${id}"]`)).filter(Boolean);
      const top = $('mainContent').scrollTop + 60;
      let t = dir > 0 ? heads.find((h) => h.offsetTop > top + 5) : [...heads].reverse().find((h) => h.offsetTop < top - 5);
      if (!t) t = dir > 0 ? heads[0] : heads[heads.length - 1];
      if (t) $('mainContent').scrollTo({ top: t.offsetTop - 50, behavior: 'smooth' });
      return;
    }
    const cur = state.section ? order.indexOf(state.section.id) : -1;
    const seq = dir > 0 ? hits.filter((id) => order.indexOf(id) > cur) : hits.filter((id) => order.indexOf(id) < cur).reverse();
    const id = seq.length ? seq[0] : (dir > 0 ? hits[0] : hits[hits.length - 1]);
    state.section = state.sections.find((s) => s.id === id);
    renderChips(); renderWitnessTabs(); renderText();
    updateFindBar();
    const first = $('textPane').querySelector('.hit');
    $('mainContent').scrollTop = 0;
    if (first) first.scrollIntoView({ block: 'center' });
  }
  function openFind() {
    $('findBar').hidden = false;
    $('findInput').focus();
    $('findInput').select();
  }
  function closeFind() {
    $('findBar').hidden = true;
    $('findInput').blur();
    if (state.find) { state.find = ''; $('findInput').value = ''; computeFind(); if (state.page) { renderChips(); renderText(); } }
  }

  // ---------- copy & share ----------
  function plainText() {
    const wid = state.wordMode ? repId() : state.witness;
    const parts = [];
    currentSections().forEach((s) => {
      const r = witnessesForSection(s.id).find((x) => x.wid === wid);
      if (r) parts.push((state.readMode ? `(${s.section_label}) ` : '') + r.content);
    });
    const where = `${shortName(state.masechet.name)} דף ${state.page.page_label}` + (!state.readMode && state.section ? `, ${state.section.section_label}` : '');
    return `${where}\n${witnessName(wid)}:\n${parts.join('\n')}`;
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {}
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) {}
    ta.remove();
    return ok;
  }
  async function doCopy() {
    if (!state.page) return;
    toast(await copyText(plainText()) ? 'הנוסח הועתק' : 'ההעתקה נכשלה');
  }
  async function doShare() {
    if (!state.page) return;
    const text = plainText();
    const plug = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Share;
    try {
      if (plug) { await plug.share({ title: 'נוסחאות התלמוד', text, dialogTitle: 'שיתוף נוסח' }); return; }
      if (navigator.share) { await navigator.share({ title: 'נוסחאות התלמוד', text }); return; }
    } catch (e) { if (e && /cancel/i.test(String(e.message || e))) return; }
    toast(await copyText(text) ? 'אין שיתוף במכשיר — הנוסח הועתק' : 'השיתוף נכשל');
  }
  function updateActions() {
    const bm = state.page && bookmarkIndex() >= 0;
    $('btnBookmark').classList.toggle('on', !!bm);
    $('btnBookmark').textContent = bm ? '★' : '☆';
    $('btnBookmark').setAttribute('aria-label', bm ? 'הסרת סימנייה' : 'הוספת סימנייה');
  }

  // ---------- sheets ----------
  function openSheet(id) {
    $(id).classList.add('open');
    $(id + 'Scrim').classList.add('open');
    $(id).scrollTop = 0;
  }
  function closeSheet(id) {
    $(id).classList.remove('open');
    $(id + 'Scrim').classList.remove('open');
  }
  const toggleSheet = (open) => open ? openSheet('settingsSheet') : closeSheet('settingsSheet');

  // swipe down to close a bottom sheet
  function sheetSwipe(sh, close) {
    let y0 = null, dy = 0;
    sh.addEventListener('touchstart', (e) => {
      if (sh.scrollTop > 0 && !e.target.closest('.sheet-handle, .sheet-title, .ws-head')) return;
      y0 = e.touches[0].clientY; dy = 0; sh.style.transition = 'none';
    }, { passive: true });
    sh.addEventListener('touchmove', (e) => {
      if (y0 === null) return;
      dy = e.touches[0].clientY - y0;
      sh.style.transform = dy > 0 ? 'translateY(' + dy + 'px)' : '';
    }, { passive: true });
    const end = () => {
      if (y0 === null) return;
      sh.style.transition = ''; sh.style.transform = '';
      if (dy > 80) close();
      y0 = null; dy = 0;
    };
    sh.addEventListener('touchend', end);
    sh.addEventListener('touchcancel', end);
  }

  function bind() {
    $('btnMenu').onclick = openDrawer;
    $('btnOpenNavEmpty').onclick = openDrawer;
    $('drawerScrim').onclick = closeDrawer;
    $('btnSettings').onclick = () => toggleSheet(true);
    $('settingsSheetScrim').onclick = () => toggleSheet(false);
    $('wordSheetScrim').onclick = () => closeSheet('wordSheet');
    $('backToMasechtot').onclick = () => showCol('m');
    $('searchBox').oninput = (e) => { showCol('m'); renderMasechtot(e.target.value.trim()); };
    $('searchBox').onkeydown = (e) => {
      if (e.key !== 'Enter') return;
      const t = findNavTarget(e.target.value.trim());
      if (t) goToTarget(t);
    };
    document.querySelectorAll('#drawerTabs button').forEach((b) => b.onclick = () => showCol(b.dataset.tab));

    $('btnPrevPage').onclick = () => goPage(-1);
    $('btnNextPage').onclick = () => goPage(1);
    $('btnFind').onclick = () => $('findBar').hidden ? openFind() : closeFind();
    $('findClose').onclick = closeFind;
    $('findPrev').onclick = () => findStep(-1);
    $('findNext').onclick = () => findStep(1);
    let ft;
    $('findInput').oninput = (e) => {
      clearTimeout(ft);
      ft = setTimeout(() => {
        state.find = e.target.value;
        computeFind();
        if (!state.page) return;
        // jump to the first hit when the current section has none
        if (!state.readMode && state.findHits.length && state.section && !state.findHits.includes(state.section.id)) findStep(1);
        else { renderChips(); renderText(); }
      }, 250);
    };
    $('findInput').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); findStep(e.shiftKey ? -1 : 1); } else if (e.key === 'Escape') closeFind(); };

    $('btnBookmark').onclick = toggleBookmark;
    $('btnCopy').onclick = doCopy;
    $('btnShare').onclick = doShare;

    document.querySelectorAll('#themeSwitch button').forEach((b) =>
      b.onclick = () => { state.theme = b.dataset.theme; applyPrefs(); savePrefs(); });
    document.querySelectorAll('#typeSwitch button').forEach((b) =>
      b.onclick = () => {
        state.wTypes[b.dataset.type] = !state.wTypes[b.dataset.type];
        applyPrefs(); savePrefs(); if (state.page) refresh();
      });
    $('fontSelect').onchange = (e) => { state.font = e.target.value; applyPrefs(); savePrefs(); };
    $('fontPlus').onclick = () => { state.fontScale = Math.min(2, +(state.fontScale + 0.1).toFixed(2)); applyPrefs(); savePrefs(); };
    $('fontMinus').onclick = () => { state.fontScale = Math.max(0.7, +(state.fontScale - 0.1).toFixed(2)); applyPrefs(); savePrefs(); };
    const refresh = () => { computeFind(); renderChips(); renderWitnessTabs(); renderText(); };
    $('toggleWordMode').onchange = (e) => { state.wordMode = e.target.checked; savePrefs(); if (state.page) refresh(); };
    $('toggleReadMode').onchange = (e) => { state.readMode = e.target.checked; savePrefs(); if (state.page) refresh(); };
    $('toggleOnlyChanged').onchange = (e) => { state.onlyChanged = e.target.checked; savePrefs(); if (state.page) refresh(); };
    // also affects which witnesses count as changed, so the tabs are rebuilt too
    $('toggleHideAbbrev').onchange = (e) => { state.hideAbbrev = e.target.checked; savePrefs(); if (state.page) refresh(); };

    // tap a word → that word in every witness; section navigation buttons
    $('textPane').addEventListener('click', (e) => {
      const nav = e.target.closest('[data-nav]');
      if (nav) { stepSection(+nav.dataset.nav); return; }
      if (String(window.getSelection ? window.getSelection() : '').length) return; // selecting text
      const sw = e.target.closest('[data-sw]');
      if (sw) { showWordSheet(+sw.closest('[data-sec]').dataset.sec, +sw.dataset.sw); return; }
      const t = e.target.closest('[data-k],[data-r]');
      const p = t && t.closest('[data-sec]');
      if (!p) return;
      if (t.dataset.k != null) openWordAt(+p.dataset.sec, +p.dataset.wid, +t.dataset.k, t.textContent);
      else openWordAt(+p.dataset.sec, repId(), +t.dataset.r, t.textContent);
    });
    $('wordSheetBody').addEventListener('click', (e) => {
      const r = e.target.closest('.ws-row');
      if (!r || state.wordMode) return;
      state.witness = +r.dataset.wid;
      // the chosen witness may be filtered out by "only changed" — show it anyway by turning the filter off
      if (!buildWitnessList().some((w) => w.wid === state.witness)) { state.onlyChanged = false; applyPrefs(); savePrefs(); }
      closeSheet('wordSheet');
      keepPlace(refresh);
    });

    // save scroll position (debounced)
    let st; $('mainContent').addEventListener('scroll', () => { clearTimeout(st); st = setTimeout(saveLast, 300); }, { passive: true });
    document.addEventListener('visibilitychange', () => { if (document.hidden) saveLast(); });

    // ---- swipe right to close the navigation drawer (it opens from the right edge) ----
    (function () {
      const dr = $('drawer'), scrim = $('drawerScrim');
      let x0 = 0, y0 = 0, drag = null, dx = 0;
      dr.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; drag = null; dx = 0; }, { passive: true });
      dr.addEventListener('touchmove', (e) => {
        const mx = e.touches[0].clientX - x0, my = e.touches[0].clientY - y0;
        if (drag === null && (Math.abs(mx) > 10 || Math.abs(my) > 10)) {
          drag = mx > 0 && Math.abs(mx) > Math.abs(my) * 1.2;
          if (drag) dr.style.transition = 'none';
        }
        if (drag) {
          dx = Math.max(0, mx);
          dr.style.transform = 'translateX(' + dx + 'px)';
          scrim.style.opacity = String(Math.max(0, 1 - dx / dr.offsetWidth));
        }
      }, { passive: true });
      const end = () => {
        if (drag) {
          dr.style.transition = ''; dr.style.transform = ''; scrim.style.opacity = '';
          if (dx > 70) closeDrawer();
        }
        drag = null; dx = 0;
      };
      dr.addEventListener('touchend', end);
      dr.addEventListener('touchcancel', end);
    })();

    // ---- swipes on the text: sideways = witnesses (tabs are RTL), pull past the end/start = next/previous section ----
    (function () {
      const main = $('mainContent'), hint = $('pullHint');
      const PULL = 90;
      let x0, y0, t0, ok = false, atTop = false, atBottom = false;
      const hideHint = () => { hint.classList.remove('show', 'ready'); };
      main.addEventListener('touchstart', (e) => {
        ok = !e.target.closest('.chip-row, .witness-tabs, .find-bar') && e.touches.length === 1 && !!state.page;
        if (!ok) return;
        x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; t0 = Date.now();
        atTop = main.scrollTop <= 1;
        atBottom = main.scrollTop + main.clientHeight >= main.scrollHeight - 2;
      }, { passive: true });
      main.addEventListener('touchmove', (e) => {
        if (!ok) return;
        const dx = e.touches[0].clientX - x0, dy = e.touches[0].clientY - y0;
        const pulling = Math.abs(dy) > Math.abs(dx) * 1.3 && ((dy < -25 && atBottom) || (dy > 25 && atTop));
        if (!pulling) { hideHint(); return; }
        const next = dy < 0;
        const what = state.readMode ? (next ? 'לדף הבא' : 'לדף הקודם') : (next ? 'לקטע הבא' : 'לקטע הקודם');
        hint.textContent = (Math.abs(dy) > PULL ? 'שחררו למעבר ' : 'משכו עוד למעבר ') + what;
        hint.classList.toggle('top', !next);
        hint.classList.add('show');
        hint.classList.toggle('ready', Math.abs(dy) > PULL);
      }, { passive: true });
      main.addEventListener('touchend', (e) => {
        hideHint();
        if (!ok) return; ok = false;
        const t = e.changedTouches[0];
        const dx = t.clientX - x0, dy = t.clientY - y0;
        if (Math.abs(dy) > PULL && Math.abs(dy) > Math.abs(dx) * 1.3) {
          if (dy < 0 && atBottom) stepSection(1);
          else if (dy > 0 && atTop) stepSection(-1);
          return;
        }
        if (Date.now() - t0 > 700 || Math.abs(dx) < 70 || Math.abs(dx) < Math.abs(dy) * 1.6) return;
        switchWitness(dx > 0 ? 1 : -1);
      }, { passive: true });
      main.addEventListener('touchcancel', () => { ok = false; hideHint(); }, { passive: true });
    })();

    sheetSwipe($('settingsSheet'), () => toggleSheet(false));
    sheetSwipe($('wordSheet'), () => closeSheet('wordSheet'));

    // Android hardware back button: close panels first, then step back, then exit
    const capApp = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
    if (capApp) capApp.addListener('backButton', () => {
      if ($('wordSheet').classList.contains('open')) closeSheet('wordSheet');
      else if ($('settingsSheet').classList.contains('open')) toggleSheet(false);
      else if ($('drawer').classList.contains('open')) {
        if (!$('colPages').hidden && $('searchBox').value === '') showCol('m'); else closeDrawer();
      }
      else if (!$('findBar').hidden) closeFind();
      else capApp.exitApp();
    });
  }

  // ---------- boot ----------
  loadPrefs(); applyPrefs(); bind(); updateTitle();
  $('filePicker').onchange = (e) => importFile(e.target.files[0]);
  $('btnPick').onclick = () => $('filePicker').click();
  $('btnReplaceDb').onclick = () => { toggleSheet(false); $('filePicker').value = ''; $('filePicker').click(); };
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}

  try {
    const bytes = await loadBytes();
    if (!bytes) { showImport('לא נמצא מאגר נתונים. בחרו את קובץ talmud.db מהמכשיר.'); return; }
    const SQL = await initSqlJs({ locateFile: (f) => 'js/' + f });
    state.db = new SQL.Database(bytes);
    state.masechtot = q('SELECT id, num, name FROM masechtot ORDER BY num');
    $('dbSourceLabel').textContent = state.dbSource || '';
    renderMasechtot();
    showCol('m');
    restoreLast();
    $('loadingScreen').hidden = true;
  } catch (e) {
    console.error(e);
    showImport('המאגר לא נטען (' + e.message + '). בחרו קובץ talmud.db תקין.');
  }
})();

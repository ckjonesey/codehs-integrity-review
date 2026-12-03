// CodeHS Integrity Review: in-page panel, data fetching, export.
(function () {
  'use strict';
  if (window.__integrityReviewLoaded) return;
  window.__integrityReviewLoaded = true;

  // Code Timeline and Code History pages use the same section/assignment IDs.
  const PAGE_RE = /\/apps?\/code_(?:timeline|history)\/section\/(\d+)\/assignment\/(\d+)/;
  const BATCH = 6;          // students per snapshot request (same as the CodeHS page)
  const PAUSE_MS = 250;     // pause between requests, to be gentle on CodeHS

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const store = {
    get: (k, d) => new Promise((res) => chrome.storage.local.get(k, (o) => res(o[k] === undefined ? d : o[k]))),
    set: (k, v) => new Promise((res) => chrome.storage.local.set({ [k]: v }, res)),
  };

  // ---------- reading CodeHS pages ----------
  function idsFromUrl(url) {
    const m = PAGE_RE.exec(url);
    return m ? { sectionId: m[1], itemId: m[2] } : null;
  }

  function labelsFromDoc(doc, itemId) {
    const title = (doc.title || '').split('|')[0].trim();
    let assignment = '';
    // Menu option values are page URLs like /app/code_timeline/section/1/assignment/2.
    const menu = doc.getElementById('filter-assignment');
    const opts = menu ? [...menu.options] : [...doc.querySelectorAll('option')];
    const opt = opts.find((o) => o.value === String(itemId) || new RegExp(`/assignment/${itemId}(?:/|\\?|$)`).test(o.value)) ||
      (menu && [...menu.options].find((o) => o.hasAttribute('selected')));
    if (opt) assignment = opt.textContent.trim();
    return { section: title || 'Section', assignment: assignment || `Assignment ${itemId}` };
  }

  function csrfToken(doc) {
    const el = doc.querySelector('[data-csrf-token]') || document.querySelector('[data-csrf-token]');
    if (el && el.dataset.csrfToken) return el.dataset.csrfToken;
    const inp = doc.querySelector('input[name="csrfmiddlewaretoken"]') || document.querySelector('input[name="csrfmiddlewaretoken"]');
    if (inp) return inp.value;
    const m = /(?:^|;\s*)csrftoken=([^;]+)/.exec(document.cookie);
    return m ? decodeURIComponent(m[1]) : '';
  }

  function parseTimeline(doc) {
    const names = new Map();
    for (const a of doc.querySelectorAll('a[href*="/student/"]')) {
      const m = /\/student\/(\d+)/.exec(a.getAttribute('href'));
      const t = a.textContent.trim();
      if (m && t && !names.has(m[1])) names.set(m[1], t);
    }
    const students = new Map();
    for (const el of doc.querySelectorAll('[data-save-reason][data-source]')) {
      const row = el.closest('[data-user-id]');
      if (!row) continue;
      const uid = row.dataset.userId;
      if (!students.has(uid)) {
        let name = names.get(uid);
        if (!name) { const a = row.querySelector('a'); name = a ? a.textContent.trim() : `Student ${uid}`; }
        students.set(uid, { userId: uid, name, events: [] });
      }
      students.get(uid).events.push({
        source: el.dataset.source,
        t: new Date(el.dataset.localIso).getTime(),
        reason: el.dataset.saveReason || '',
        display: el.dataset.saveReasonDisplay || '',
        code: null,
      });
    }
    // The snapshot request needs the course-item ID from the page (data-item-id),
    // which is different from the assignment ID in the URL.
    const urlEl = doc.querySelector('[data-snapshots-url]');
    return {
      students: [...students.values()],
      snapshotsUrl: (urlEl && urlEl.dataset.snapshotsUrl) || '/code_timeline/snapshots',
      postSectionId: urlEl && urlEl.dataset.sectionId,
      postItemId: urlEl && urlEl.dataset.itemId,
    };
  }

  async function fetchSnapshots(url, token, sectionId, itemId, userIds) {
    const body = new URLSearchParams();
    body.append('csrfmiddlewaretoken', token);
    body.append('section_id', sectionId);
    body.append('item_id', itemId);
    for (const id of userIds) body.append('student_ids[]', id);
    const res = await fetch(url, {
      method: 'POST', credentials: 'same-origin', body,
      headers: { 'X-CSRFToken': token, 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
    });
    if (!res.ok) throw new Error(`Snapshot request failed (HTTP ${res.status})`);
    const json = await res.json();
    if (!json || !json.snapshots) throw new Error('Snapshot response had no snapshots');
    return json.snapshots;
  }

  async function loadPage(page, progress) {
    // The plain page is only a shell; CodeHS fills in the timeline with this same
    // URL plus include_by_ajax_full_render=1 (see include_by_ajax.js on their side).
    const url = `/app/code_timeline/section/${page.sectionId}/assignment/${page.itemId}?include_by_ajax_full_render=1`;
    progress(`Loading ${page.section} — ${page.assignment}…`);
    const res = await fetch(url, { credentials: 'same-origin', headers: { 'X-Requested-With': 'XMLHttpRequest' } });
    if (!res.ok) throw new Error(`Could not open the Code Timeline page (HTTP ${res.status})`);
    const doc = new DOMParser().parseFromString(await res.text(), 'text/html');
    const labels = labelsFromDoc(doc, page.itemId);
    const { students, snapshotsUrl, postSectionId, postItemId } = parseTimeline(doc);
    if (!students.length) throw new Error(`No timeline data found for ${labels.section} — ${labels.assignment}. CodeHS may have changed the page.`);
    const token = csrfToken(doc);
    let done = 0, snapCount = 0, missing = 0;
    for (let i = 0; i < students.length; i += BATCH) {
      const batch = students.slice(i, i + BATCH);
      const snaps = await fetchSnapshots(snapshotsUrl, token, postSectionId || page.sectionId, postItemId || page.itemId, batch.map((s) => s.userId));
      for (const s of batch) {
        for (const e of s.events) {
          const sn = snaps[e.source];
          if (sn) { e.code = sn.code == null ? '' : String(sn.code); e.fileName = sn.file_name; snapCount++; } else missing++;
        }
      }
      done += batch.length;
      progress(`${labels.section} — ${labels.assignment}: ${done}/${students.length} students`);
      await sleep(PAUSE_MS);
    }
    for (const s of students) {
      s.section = page.section || labels.section;
      s.sectionId = page.sectionId;
      s.itemId = page.itemId;
      s.assignment = page.assignment || labels.assignment;
    }
    return { students, info: { section: page.section || labels.section, assignment: page.assignment || labels.assignment, students: students.length, snapshots: snapCount, missing } };
  }

  // ---------- prior flags (kept on this computer only) ----------
  async function priorFlagsFor(results, itemIds) {
    const hist = await store.get('history', {});
    const out = {};
    for (const r of results) {
      const past = (hist[r.userId] || []).filter((h) => !itemIds.includes(h.itemId) && h.level !== 'None noted');
      if (past.length) out[r.userId] = past.map((h) => `${h.level} on ${h.assignment} (${h.date})`);
    }
    return out;
  }
  async function saveHistory(results) {
    const hist = await store.get('history', {});
    const date = new Date().toLocaleDateString('en-US');
    for (const r of results) {
      const list = (hist[r.userId] || []).filter((h) => h.itemId !== r.itemId);
      list.push({ itemId: r.itemId, assignment: r.assignment, level: r.level, date });
      hist[r.userId] = list;
    }
    await store.set('history', hist);
  }

  // ---------- UI ----------
  const host = document.createElement('div');
  host.id = 'integrity-review-host';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
  <link rel="stylesheet" href="${chrome.runtime.getURL('panel.css')}">
  <button class="fab" title="Integrity Review">Integrity Review</button>
  <div class="panel" hidden>
    <div class="head"><strong>Integrity Review <span class="ver">v${chrome.runtime.getManifest().version}</span></strong><button class="x" title="Close">×</button></div>
    <div class="body">
      <section class="current"></section>
      <section>
        <div class="label">Pages to review</div>
        <ul class="queue"></ul>
        <p class="hint">Use the CodeHS Section and Assignment menus to open each page, then add it. Students are compared against everyone in the list, so add all sections for one assignment together.</p>
        <div class="row">
          <button class="run primary">Run review</button>
          <button class="clear">Clear list</button>
        </div>
      </section>
      <div class="status"></div>
      <section class="results" hidden>
        <div class="counts"></div>
        <div class="row"><button class="download primary">Download Excel</button><label class="filter"><input type="checkbox" class="hideNone" checked> Hide "None noted"</label></div>
        <table><thead><tr><th>Level</th><th>Student</th><th>Section</th><th>Key evidence</th></tr></thead><tbody></tbody></table>
        <p class="foot">Triage, not a verdict. Confirm in Code Replay at the listed times before talking to a student.</p>
      </section>
      <details class="more"><summary>Settings</summary>
        <button class="clearHistory">Forget saved prior flags</button>
        <p class="hint">Prior flags are kept only in this Chrome profile so later reviews can show earlier concern levels.</p>
      </details>
    </div>
  </div>`;
  document.documentElement.appendChild(host);

  const $ = (sel) => shadow.querySelector(sel);
  const fab = $('.fab'), panel = $('.panel');
  let lastRun = null;

  function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
  function setStatus(msg, isError) { const s = $('.status'); s.textContent = msg || ''; s.className = 'status' + (isError ? ' error' : ''); }

  // Every place the open section/assignment might show up. CodeHS doesn't always
  // put both IDs in the address, and some views hold the timeline in a frame.
  function docsToSearch() {
    const docs = [document];
    for (const f of document.querySelectorAll('iframe')) {
      try { if (f.contentDocument) docs.push(f.contentDocument); } catch (e) { /* other site */ }
    }
    return docs;
  }

  function findPage() {
    const seen = [];
    for (const doc of docsToSearch()) {
      const loc = doc.location || location;
      const addr = (loc.pathname || '') + (loc.search || '') + (loc.hash || '');
      seen.push(addr);
      let ids = idsFromUrl(addr);
      if (!ids) {
        // Assignment menu: option values are timeline URLs.
        const menus = [doc.getElementById('filter-assignment'), ...doc.querySelectorAll('select')].filter(Boolean);
        for (const m of menus) {
          const opt = m.selectedIndex >= 0 ? m.options[m.selectedIndex] : null;
          ids = idsFromUrl(m.value || '') || (opt && idsFromUrl(opt.value || ''));
          if (ids) break;
        }
      }
      if (!ids) {
        // Links on the page that point at this assignment's timeline or history.
        const a = doc.querySelector('a[href*="/code_timeline/section/"][href*="/assignment/"][aria-current], link[rel="canonical"][href*="/assignment/"]');
        if (a) ids = idsFromUrl(a.getAttribute('href'));
      }
      if (ids) {
        const labels = labelsFromDoc(doc, ids.itemId);
        const secMenu = doc.getElementById('filter-section');
        const secOpt = secMenu && secMenu.selectedIndex >= 0 ? secMenu.options[secMenu.selectedIndex] : null;
        if (secOpt && secOpt.textContent.trim()) labels.section = secOpt.textContent.trim();
        return { page: Object.assign(ids, labels), seen };
      }
    }
    return { page: null, seen };
  }

  function currentPage() { return findPage().page; }

  // After the extension is reloaded, the copy already running in an open tab
  // loses access to storage until the tab is refreshed.
  function contextAlive() {
    try { return !!(chrome.runtime && chrome.runtime.id); } catch (e) { return false; }
  }
  const STALE_MSG = 'The extension was updated or reloaded. Refresh this CodeHS tab (⌘R), then try again.';

  async function renderQueue() {
    const q = await store.get('queue', []);
    const ul = $('.queue');
    ul.innerHTML = q.length ? '' : '<li class="empty">None yet</li>';
    q.forEach((p, i) => {
      const li = document.createElement('li');
      li.innerHTML = `<span>${esc(p.section)} — ${esc(p.assignment)}</span><button class="rm" title="Remove">×</button>`;
      li.querySelector('.rm').onclick = async () => { q.splice(i, 1); await store.set('queue', q); renderQueue(); };
      ul.appendChild(li);
    });
    $('.run').disabled = !q.length;
  }

  async function addToQueue(cur) {
    if (!contextAlive()) { setStatus(STALE_MSG, true); return; }
    try {
      const q = await store.get('queue', []);
      if (q.some((p) => p.sectionId === cur.sectionId && p.itemId === cur.itemId)) {
        setStatus(`Already in the list: ${cur.section} — ${cur.assignment}`);
        return;
      }
      q.push(cur);
      await store.set('queue', q);
      await renderQueue();
      setStatus(`Added: ${cur.section} — ${cur.assignment} (${q.length} in the list)`);
    } catch (err) {
      console.error('[IntegrityReview]', err);
      setStatus(/context invalidated/i.test(err.message) ? STALE_MSG : `Couldn't add this page: ${err.message}`, true);
    }
  }

  function renderCurrent() {
    const { page: cur, seen } = findPage();
    const box = $('.current');
    if (!cur) {
      const hasMenu = docsToSearch().some((d) => d.getElementById('filter-assignment'));
      box.innerHTML = '<div class="label">This page</div><p class="hint">No assignment picked yet. Open Academic Integrity → <b>Code Timeline</b>, then choose a section and an assignment with the CodeHS menus. The <b>Add this page</b> button appears here once both are chosen.</p>' +
        '<details class="more"><summary>Add by link instead</summary>' +
        '<div class="row"><input class="paste" placeholder="Paste a Code Timeline or Code History link" /><button class="usePaste">Add link</button></div>' +
        `<p class="hint diag">Panel sees: ${esc(seen.join(' | '))} · assignment menu ${hasMenu ? 'found' : 'not found'}</p></details>`;
      box.querySelector('.usePaste').onclick = async () => {
        const ids = idsFromUrl(box.querySelector('.paste').value || '');
        if (!ids) { setStatus('That link has no section and assignment in it. It should contain …/section/123/assignment/456', true); return; }
        await addToQueue(Object.assign(ids, { section: `Section ${ids.sectionId}`, assignment: `Assignment ${ids.itemId}` }));
      };
      return;
    }
    box.innerHTML = `<div class="label">This page</div><div class="cur">${esc(cur.section)} — ${esc(cur.assignment)}</div><button class="add">Add this page</button>`;
    box.querySelector('.add').onclick = () => addToQueue(cur);
  }

  function renderResults() {
    if (!lastRun) return;
    const { analysis } = lastRun;
    const res = analysis.results;
    $('.results').hidden = false;
    panel.classList.add('wide');
    const counts = { High: 0, Medium: 0, Low: 0, 'None noted': 0 };
    res.forEach((r) => counts[r.level]++);
    $('.counts').innerHTML = Object.entries(counts).map(([k, v]) => `<span class="chip ${k.replace(' ', '')}">${k}: ${v}</span>`).join('');
    const hideNone = $('.hideNone').checked;
    const tb = $('tbody');
    tb.innerHTML = '';
    for (const r of res) {
      if (hideNone && r.level === 'None noted') continue;
      const tr = document.createElement('tr');
      const href = `/app/code_history/section/${r.sectionId}/assignment/${r.itemId}/student/${r.userId}`;
      tr.innerHTML = `<td><span class="chip ${r.level.replace(' ', '')}">${esc(r.level)}</span></td>
        <td><a href="${href}" target="_blank" rel="noopener">${esc(r.name)}</a>${lastRun.prior[r.userId] ? `<div class="prior">Prior: ${esc(lastRun.prior[r.userId].join('; '))}</div>` : ''}</td>
        <td>${esc(r.section)}<div class="sub">${esc(r.assignment)}</div></td>
        <td>${esc(r.evidence)}${r.indicators ? `<div class="sub">${esc(r.indicators)}</div>` : ''}</td>`;
      tb.appendChild(tr);
    }
  }

  async function run() {
    const q = await store.get('queue', []);
    if (!q.length) return;
    $('.run').disabled = true;
    $('.results').hidden = true;
    try {
      const all = [], pages = [];
      for (const p of q) {
        const { students, info } = await loadPage(p, setStatus);
        all.push(...students);
        pages.push(info);
      }
      setStatus(`Analyzing ${all.length} students…`);
      await sleep(30);
      const analysis = IntegrityAnalyze.analyzeAll(all);
      const prior = await priorFlagsFor(analysis.results, q.map((p) => p.itemId));
      await saveHistory(analysis.results);
      lastRun = { analysis, prior, pages, pulledAt: new Date().toLocaleString('en-US'), queue: q };
      const missing = pages.reduce((s, p) => s + p.missing, 0);
      const skipped = analysis.skippedEmpty || 0;
      setStatus(`Done: ${analysis.results.length} students, ${pages.reduce((s, p) => s + p.snapshots, 0).toLocaleString()} snapshots.` +
        (skipped ? ` (${skipped} starter-code-only entries left out: those students are listed under the assignment they worked on.)` : '') +
        (missing ? ` (${missing} snapshots had no code and were skipped.)` : ''));
      renderResults();
    } catch (err) {
      console.error('[IntegrityReview]', err);
      setStatus(`Stopped: ${err.message}`, true);
    } finally {
      $('.run').disabled = false;
    }
  }

  function download() {
    if (!lastRun) return;
    const sheets = IntegrityReport.buildSheets(lastRun.analysis, { pulledAt: lastRun.pulledAt, pages: lastRun.pages, skippedEmpty: lastRun.analysis.skippedEmpty }, lastRun.prior);
    const bytes = IntegrityXlsx.buildXlsx(sheets);
    const assignments = [...new Set(lastRun.pages.map((p) => p.assignment))];
    const nums = assignments.map((a) => (/^[\d.]+/.exec(a) || [''])[0]).filter(Boolean);
    const base = (assignments.length === 1 ? assignments[0] : nums.length === assignments.length ? nums.join('_') : 'Multi').replace(/[^\w.\- ]+/g, '').trim().replace(/\s+/g, '_').slice(0, 50);
    const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `Integrity_Review_${base}_${new Date().toISOString().slice(0, 10)}.xlsx`;
    shadow.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  }

  fab.onclick = () => { panel.hidden = !panel.hidden; if (!panel.hidden) { renderCurrent(); renderQueue(); } };
  $('.x').onclick = () => { panel.hidden = true; };
  $('.run').onclick = run;
  $('.clear').onclick = async () => { await store.set('queue', []); renderQueue(); };
  $('.download').onclick = download;
  $('.hideNone').onchange = renderResults;
  $('.clearHistory').onclick = async () => { await store.set('history', {}); setStatus('Saved prior flags cleared.'); };

  // CodeHS switches pages without a full reload; keep the panel in sync.
  let lastPath = '';
  setInterval(() => {
    const onAI = /\/apps?\/(code_timeline|academic_integrity|code_history)/.test(location.pathname);
    host.style.display = onAI ? '' : 'none';
    const found = findPage();
    const key = location.href + '|' + (found.page ? found.page.sectionId + '/' + found.page.itemId : '') + '|' + found.seen.join();
    if (key !== lastPath) { lastPath = key; if (!panel.hidden) renderCurrent(); }
  }, 800);
})();

// CodeHS Integrity Review: analysis engine.
// Pure functions, no browser APIs, so it can be tested outside Chrome.
// Input per student: { userId, name, section, sectionId, itemId, assignment,
//   events: [{ t: ms timestamp, reason, display, code: string|null }] }
(function (root) {
  'use strict';
  const MIN = 60000;

  // ---------- thresholds (tune here) ----------
  const T = {
    burstChars: 300,          // chars added in one interval with no paste
    burstRate: 300,           // chars per minute
    minIntervalMin: 1 / 3,    // treat gaps shorter than 20s as 20s when computing rate
    steadyChars: 120,         // "steady output" minute
    steadyCount: 15,          // how many steady minutes before it counts
    pasteNewChars: 300,       // paste of brand-new code worth noting
    pasteSupportChars: 600,   // paste of new code that counts as a supporting indicator
    pasteMediumChars: 500,    // paste of new code that is a big share of the program -> Medium
    pasteMediumShare: 0.35,
    bigPasteChars: 1000,      // paste that is most of the program -> High
    bigPasteShare: 0.5,
    burstGrowthShare: 0.5,    // a fast interval must grow the program by half of what it added
    wipeBurstWindowMin: 30,   // a restart counts only if fast typing follows within this window
    stackIndent: 80,          // leading spaces that signal stacking
    stackRise: 60,            // indentation climbs this much over lines that never step back
    topDownCorr: 0.9,
    topDownMinChars: 1000,
    autoTypeStreak: 7,        // straight one-minute autosaves of steady typing, no runs between...
    autoTypeMaxRunsPer1000: 2.5, // ...by a student who barely tests -> High
    pasteTransientMin: 2,     // a paste removed again within this many minutes isn't counted
    lowRunsPer1000: 2.5,      // runs per 1,000 chars actually typed (edits count only changed chars)
    lowTestMinTyped: 1000,
    littleDeleteRatio: 0.2,
    littleDeleteMinTyped: 2000,
    paceFactor: 1.4,          // pace above 1.4x the class 75th percentile
    paceFloor: 40,
    paceMinMinutes: 15,
    inlineRatio: 0.8,
    inlineMinComments: 5,
    wipeShare: 0.2,           // code drops to under 20% of what it was
    wipeMinChars: 800,
    breakGapMin: 5,           // gaps longer than this count as a break
  };

  // ---------- small helpers ----------
  const nonSpace = (s) => (s ? s.replace(/\s/g, '').length : 0);
  const splitLines = (code) => (code || '').replace(/\r\n?/g, '\n').split('\n');
  const key = (l) => l.trim();

  function leadingSpaces(line) {
    let n = 0;
    for (const ch of line) {
      if (ch === ' ') n += 1;
      else if (ch === '\t') n += 4;
      else break;
    }
    return n;
  }

  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function fmtTime(ms) {
    const d = new Date(ms);
    let h = d.getHours();
    const ap = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return `${h}:${pad2(d.getMinutes())} ${ap}`;
  }
  function fmtDate(ms) { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()}`; }
  function fmtWhen(ms) { return `${fmtDate(ms)} ${fmtTime(ms)}`; }
  function fmtRange(a, b) {
    if (fmtDate(a) === fmtDate(b)) return `on ${fmtDate(a)} from ${fmtTime(a)} to ${fmtTime(b)}`;
    return `from ${fmtWhen(a)} to ${fmtWhen(b)}`;
  }
  function fmtStamp(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  const k1 = (n) => (n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(Math.round(n)));
  const comma = (n) => Math.round(n).toLocaleString('en-US');

  function isRun(ev) { return ev.reason === 'run' || /ran code/i.test(ev.display || ''); }
  function isPaste(ev) { return /paste/i.test(ev.reason || '') || /paste/i.test(ev.display || ''); }
  function isImport(ev) { return /import|fromassignment/i.test(ev.reason || '') || /import/i.test(ev.display || ''); }
  // CodeHS logs one snapshot per student with no reason: the starter code.
  function isStarter(ev) { return !ev.reason && !ev.display; }

  // How much of line b is shared with line a at the start and end.
  function sharedEnds(a, b) {
    const max = Math.min(a.length, b.length);
    let pre = 0;
    while (pre < max && a[pre] === b[pre]) pre++;
    let suf = 0;
    while (suf < max - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
    return { pre, suf };
  }

  // Line diff that ignores order. A new line that closely matches a removed line
  // (e.g. a number changed in a draw call) counts only the characters that changed,
  // not the whole line. Returns:
  //   added: lines with no close match (whole lines that are new to this snapshot)
  //   addedChars / deletedChars: characters actually typed / removed
  function lineDiff(oldLines, newLines) {
    const counts = new Map();
    for (const l of oldLines) { const k = key(l); if (k) counts.set(k, (counts.get(k) || 0) + 1); }
    const addedRaw = [];
    for (const l of newLines) {
      const k = key(l);
      if (!k) continue;
      const c = counts.get(k) || 0;
      if (c > 0) counts.set(k, c - 1); else addedRaw.push(k);
    }
    const removed = [];
    for (const [k, c] of counts) for (let j = 0; j < c; j++) removed.push(k);

    const added = [];
    const used = new Uint8Array(removed.length);
    let addedChars = 0, deletedChars = 0;
    const tryPair = removed.length && addedRaw.length * removed.length <= 40000;
    for (const a of addedRaw) {
      let best = -1, bestShared = 0, bestEnds = null;
      if (tryPair) {
        for (let r = 0; r < removed.length; r++) {
          if (used[r]) continue;
          const b = removed[r];
          const ends = sharedEnds(b, a);
          const shared = ends.pre + ends.suf;
          if (shared > bestShared) { bestShared = shared; best = r; bestEnds = ends; }
        }
      }
      if (best >= 0 && bestShared >= 0.5 * Math.max(a.length, removed[best].length)) {
        used[best] = 1;
        const b = removed[best];
        addedChars += nonSpace(a.slice(bestEnds.pre, a.length - bestEnds.suf));
        deletedChars += nonSpace(b.slice(bestEnds.pre, b.length - bestEnds.suf));
      } else {
        added.push(a);
        addedChars += nonSpace(a);
      }
    }
    for (let r = 0; r < removed.length; r++) if (!used[r]) deletedChars += nonSpace(removed[r]);
    return { added, addedChars, deletedChars };
  }

  // Spearman rank correlation.
  function rank(arr) {
    const idx = arr.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
    const r = new Array(arr.length);
    let i = 0;
    while (i < idx.length) {
      let j = i;
      while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
      const avg = (i + j) / 2;
      for (let k = i; k <= j; k++) r[idx[k][1]] = avg;
      i = j + 1;
    }
    return r;
  }
  function spearman(a, b) {
    if (a.length < 3) return null;
    const ra = rank(a), rb = rank(b);
    const n = a.length;
    const ma = ra.reduce((s, x) => s + x, 0) / n, mb = rb.reduce((s, x) => s + x, 0) / n;
    let num = 0, da = 0, db = 0;
    for (let i = 0; i < n; i++) {
      num += (ra[i] - ma) * (rb[i] - mb);
      da += (ra[i] - ma) ** 2;
      db += (rb[i] - mb) ** 2;
    }
    if (!da || !db) return null;
    return num / Math.sqrt(da * db);
  }

  function percentile(sorted, p) {
    if (!sorted.length) return null;
    const pos = (sorted.length - 1) * p;
    const lo = Math.floor(pos), hi = Math.ceil(pos);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
  }

  function commentPrefix(code, fileName) {
    if (/\.(js|java|c|cpp|cs|ts|jsx|swift|kt)$/i.test(fileName || '')) return '//';
    if (/\.py$/i.test(fileName || '')) return '#';
    if (/^\s*(def |import |from \w+ import|print\()/m.test(code)) return '#';
    if (/^\s*(function |var |let |const )/m.test(code)) return '//';
    return '#';
  }

  // ---------- per-student analysis ----------
  function analyzeStudent(stu) {
    const evs = stu.events.slice().sort((a, b) => a.t - b.t);
    // Carry code forward when a snapshot has no code.
    let last = '';
    for (const e of evs) { if (e.code == null) e.code = last; last = e.code; }

    const n = evs.length;
    const res = {
      userId: stu.userId, name: stu.name, section: stu.section, sectionId: stu.sectionId,
      itemId: stu.itemId, assignment: stu.assignment,
      saves: n, runs: 0, pastes: 0, finalChars: 0, finalNonSpace: 0, activeMinutes: 0,
      firstSave: n ? evs[0].t : null, lastSave: n ? evs[n - 1].t : null,
      typed: 0, deleted: 0, corr: null,
      stacking: [], bursts: [], steady: 0, newPastes: [], wipes: [], undos: [], restores: [],
      comments: 0, inlineComments: 0, constructs: [],
    };
    if (!n) return res;

    res.ownEvents = evs.filter((e) => !isStarter(e)).length;
    const finalCode = evs[n - 1].code || '';
    res.finalChars = finalCode.length;
    res.finalNonSpace = nonSpace(finalCode);
    const prefix = commentPrefix(finalCode, evs[n - 1].fileName);

    const firstSeen = new Map();   // trimmed line -> first event index
    const exactCodes = new Map();  // full code -> first event index
    let active = 0;
    let stackEp = null;
    const candidates = [];
    let lastSaveT = null, streak = 0, streakStart = null;
    res.bestStreak = { len: 0 };

    for (let i = 0; i < n; i++) {
      const e = evs[i];
      const prev = i ? evs[i - 1] : { code: '', t: e.t };
      const curLines = splitLines(e.code);
      const prevLines = splitLines(prev.code);
      const gapMin = i ? (e.t - prev.t) / MIN : 0;
      if (i) active += Math.min(gapMin, T.breakGapMin);

      if (isRun(e)) res.runs++;
      const starter = isStarter(e);
      const paste = isPaste(e) && !isImport(e);
      if (paste) res.pastes++;
      if (starter || isImport(e)) {
        // Starter code / imported code: remember its lines, but don't count them as typed or pasted.
        for (const l of curLines) { const k = key(l); if (k && !firstSeen.has(k)) firstSeen.set(k, i); }
        if (!exactCodes.has(e.code)) exactCodes.set(e.code, i);
        continue;
      }

      const d = i ? lineDiff(prevLines, curLines) : lineDiff([], curLines);
      let newChars = 0, newLineCount = 0;
      const newLines = [];
      for (const k of d.added) if (!firstSeen.has(k)) { newChars += nonSpace(k); newLineCount++; newLines.push(k); }
      const exactRestore = exactCodes.has(e.code) && exactCodes.get(e.code) < i - 1;

      if (!paste && !isImport(e)) res.typed += d.addedChars;
      res.deleted += d.deletedChars;

      // Pastes of brand-new code (not the student's own earlier lines).
      if (paste && newChars >= T.pasteNewChars) {
        // Was it removed again within a couple of minutes (pasted by mistake)?
        let transient = false;
        for (let j = i + 1; j < n && evs[j].t - e.t <= T.pasteTransientMin * MIN; j++) {
          const later = new Set(splitLines(evs[j].code).map(key));
          if (!newLines.some((k) => later.has(k))) { transient = true; break; }
        }
        res.newPastes.push({ t: e.t, chars: newChars, lines: newLineCount, intoEmpty: nonSpace(prev.code) < 50, transient });
      }

      // Inhuman typing speed / steady output (non-paste intervals only).
      if (isRun(e) || paste) streak = 0;
      if (i && !paste && !isImport(e)) {
        const rate = d.addedChars / Math.max(gapMin, T.minIntervalMin);
        const growth = nonSpace(e.code) - nonSpace(prev.code);
        // Typing tools make the program longer; rearranging or renaming code doesn't.
        if (d.addedChars >= T.burstChars && rate >= T.burstRate && growth >= d.addedChars * T.burstGrowthShare) {
          candidates.push({ i, t: e.t, chars: d.addedChars, rate: Math.round(rate), mostlyNew: newChars >= d.addedChars * 0.5 && !exactRestore });
        }
        if (e.reason === 'autosave') {
          // Steady minute: about a minute since the last autosave, 120+ chars typed, program grew.
          const saveGap = lastSaveT == null ? gapMin : (e.t - lastSaveT) / MIN;
          const steady = saveGap <= 1.7 && d.addedChars >= T.steadyChars && growth >= T.steadyChars * 0.5;
          if (steady) {
            res.steady++;
            if (!streak) streakStart = lastSaveT == null ? prev.t : lastSaveT;
            streak++;
            if (streak > res.bestStreak.len) res.bestStreak = { len: streak, start: streakStart, end: e.t };
          } else streak = 0;
        }
      }
      if (e.reason === 'autosave') lastSaveT = e.t;

      // Wipe and rebuild (ignore undo: the very next snapshot, within 90s, has the code back).
      const prevNS = nonSpace(prev.code), curNS = nonSpace(e.code);
      if (i && prevNS >= T.wipeMinChars && curNS < prevNS * T.wipeShare) {
        let undo = false;
        if (i + 1 < n && evs[i + 1].t - e.t <= 1.5 * MIN &&
            (evs[i + 1].code === prev.code || nonSpace(evs[i + 1].code) >= prevNS * 0.95)) undo = true;
        let rebuilt = false;
        for (let j = i + 1; j < n; j++) if (nonSpace(evs[j].code) >= prevNS * 0.6) { rebuilt = true; break; }
        if (undo) res.undos.push({ t: e.t, chars: prevNS - curNS });
        else res.wipes.push({ t: e.t, chars: prevNS - curNS, rebuilt });
      }

      // Indentation stacking: indentation keeps climbing over lines that never step back.
      let maxIndent = 0, runStart = 0, bestRise = 0, lastIndent = -1;
      for (const l of curLines) {
        if (!l.trim()) continue;
        const ind = leadingSpaces(l);
        if (ind > maxIndent) maxIndent = ind;
        if (ind < lastIndent) runStart = ind;
        if (lastIndent < 0) runStart = ind;
        if (ind - runStart > bestRise) bestRise = ind - runStart;
        lastIndent = ind;
      }
      const stacked = maxIndent >= T.stackIndent && bestRise >= T.stackRise;
      if (stacked) {
        if (!stackEp) stackEp = { start: e.t, end: e.t, snapshots: 0, maxIndent: 0, runs: 0, startChars: curNS, endChars: curNS };
        stackEp.end = e.t; stackEp.snapshots++; stackEp.endChars = curNS;
        stackEp.maxIndent = Math.max(stackEp.maxIndent, maxIndent);
        if (isRun(e)) stackEp.runs++;
      } else if (stackEp) {
        stackEp.fixedAt = e.t;
        res.stacking.push(stackEp); stackEp = null;
      }

      for (const l of curLines) { const k = key(l); if (k && !firstSeen.has(k)) firstSeen.set(k, i); }
      if (!exactCodes.has(e.code)) exactCodes.set(e.code, i);
    }
    if (stackEp) res.stacking.push(stackEp);
    res.activeMinutes = Math.round(active + 1);

    // A fast interval counts if it added new code, or if it sits next to another fast
    // interval (sustained retyping, even of the student's own code). An isolated jump
    // that only brought back earlier code is an undo/restore and is just noted.
    const idxs = new Set(candidates.map((c) => c.i));
    for (const c of candidates) {
      const sustained = idxs.has(c.i - 1) || idxs.has(c.i + 1);
      if (c.mostlyNew || sustained) res.bursts.push({ t: c.t, chars: c.chars, rate: c.rate, sustained });
      else res.restores.push({ t: c.t, chars: c.chars });
    }
    // A restart only counts when fast typing follows it; otherwise it's a normal restart.
    for (const w of res.wipes) {
      w.fast = res.bursts.some((b) => b.t >= w.t && b.t - w.t <= T.wipeBurstWindowMin * MIN);
    }

    // Line order: when each final line first appeared vs where it sits.
    const finalLines = splitLines(finalCode).map(key).filter(Boolean);
    if (finalLines.length >= 15) {
      const pos = [], when = [];
      finalLines.forEach((k, j) => { if (firstSeen.has(k)) { pos.push(j); when.push(firstSeen.get(k)); } });
      const c = spearman(pos, when);
      res.corr = c == null ? null : Math.round(c * 100) / 100;
    }

    // Comments typed in-line with the code below them.
    const all = splitLines(finalCode);
    const bannerRe = new RegExp('^' + (prefix === '#' ? '#' : '\\/\\/') + '\\s*[=\\-#*~_]{8,}');
    let banners = 0;
    for (let j = 0; j < all.length; j++) {
      const k = key(all[j]);
      if (!k.startsWith(prefix) || k.startsWith('#!')) continue;
      if (bannerRe.test(k) || /^#{8,}/.test(k)) { banners++; continue; }
      let below = null;
      for (let m = j + 1; m < all.length; m++) {
        const km = key(all[m]);
        if (km && !km.startsWith(prefix)) { below = km; break; }
      }
      if (!below || !firstSeen.has(k) || !firstSeen.has(below)) continue;
      res.comments++;
      if (firstSeen.get(k) <= firstSeen.get(below)) res.inlineComments++;
    }

    if (prefix === '#') {
      if (/("""|''')/.test(finalCode)) res.constructs.push('docstrings');
      if (/\blambda\b/.test(finalCode)) res.constructs.push('lambda');
      if (/__name__\s*==\s*['"]__main__['"]/.test(finalCode)) res.constructs.push('__main__ guard');
    }
    if (/^\s*class\s+\w+/m.test(finalCode)) res.constructs.push('class');
    if (banners >= 2) res.constructs.push('banner comments');
    return res;
  }

  // ---------- class-relative flags, levels and wording ----------
  function finalize(results) {
    const withWork = results.filter((r) => r.typed >= T.lowTestMinTyped);
    const runsPer = withWork.map((r) => (r.runs * 1000) / r.typed).sort((a, b) => a - b);
    const paces = results.filter((r) => r.activeMinutes >= T.paceMinMinutes)
      .map((r) => r.finalChars / r.activeMinutes).sort((a, b) => a - b);
    const cls = {
      runsP25: percentile(runsPer, 0.25), runsP75: percentile(runsPer, 0.75),
      paceP25: percentile(paces, 0.25), paceP75: percentile(paces, 0.75),
    };
    const runsRange = cls.runsP25 != null ? `most of class ${cls.runsP25.toFixed(0)}–${cls.runsP75.toFixed(0)}` : '';
    const paceRange = cls.paceP25 != null ? `most of class ${Math.round(cls.paceP25)}–${Math.round(cls.paceP75)}` : '';
    const paceLimit = Math.max(T.paceFloor, (cls.paceP75 || 0) * T.paceFactor);

    for (const r of results) {
      const strong = [], support = [], notes = [];

      if (!r.saves || !r.finalNonSpace || !r.ownEvents) {
        r.level = 'None noted';
        r.evidence = !r.saves ? 'No saves found.' : !r.ownEvents ? 'Not started (only the starter code is saved).' : `No work saved (${r.saves} empty save${r.saves === 1 ? '' : 's'}).`;
        r.indicators = '';
        r.pace = 0;
        r.firstSaveText = r.firstSave ? fmtStamp(r.firstSave) : '';
        r.lastSaveText = r.lastSave ? fmtStamp(r.lastSave) : '';
        continue;
      }

      for (const s of r.stacking) {
        const when = s.start === s.end ? `at ${fmtWhen(s.start)}` : fmtRange(s.start, s.end);
        let txt = `Auto-typer fingerprint: ${when}, ${s.snapshots} snapshot${s.snapshots === 1 ? ' shows' : 's show'} indentation stacking line after line, up to ${s.maxIndent} spaces (a typing tool types its own indentation on top of the editor's auto-indent; a person would see and fix this right away).`;
        if (s.runs) txt += ` Ran it ${s.runs} time${s.runs === 1 ? '' : 's'} while the indentation was broken.`;
        if (s.fixedAt) txt += ` Indentation flattened by ${fmtTime(s.fixedAt)}.`;
        strong.push(txt);
      }
      const sustainedBursts = r.bursts.filter((b) => b.sustained);
      let medium = false;
      if (r.bursts.length) {
        const top = r.bursts.reduce((a, b) => (b.rate > a.rate ? b : a));
        const times = r.bursts.slice(0, 4).map((b) => fmtWhen(b.t)).join(', ');
        if (sustainedBursts.length) {
          strong.push(`Inhuman typing speed: ${r.bursts.length} interval${r.bursts.length === 1 ? '' : 's'} added ${T.burstChars}+ chars with no paste event, up to ~${comma(top.rate)} chars/min (${times}${r.bursts.length > 4 ? ', …' : ''}).`);
        } else {
          if (r.bursts.some((b) => b.chars >= T.pasteMediumChars)) medium = true;
          notes.push(`Possible unlogged paste: ${r.bursts.map((b) => `+${comma(b.chars)} chars of new code at ${fmtWhen(b.t)}`).join('; ')} with no paste event (single fast interval; check Code Replay).`);
        }
      }
      const runsPerK = r.typed ? (r.runs * 1000) / r.typed : null;
      if (r.bestStreak.len >= T.autoTypeStreak && runsPerK != null && runsPerK < T.autoTypeMaxRunsPer1000) {
        strong.push(`Sustained auto-typing pattern: ${r.bestStreak.len} straight one-minute autosaves ${fmtRange(r.bestStreak.start, r.bestStreak.end)}, each adding ${T.steadyChars}+ chars with no runs in between, and only ${runsPerK.toFixed(1)} runs per 1,000 chars typed overall.`);
      }
      for (const p of r.newPastes.filter((x) => x.transient)) {
        notes.push(`A ${comma(p.chars)}-char paste at ${fmtWhen(p.t)} was removed again within ${T.pasteTransientMin} minutes, not counted.`);
      }
      const realPastes = r.newPastes.filter((x) => !x.transient);
      const bigPastes = realPastes.filter((p) => p.chars >= T.bigPasteChars && p.chars >= r.finalNonSpace * T.bigPasteShare);
      for (const p of bigPastes) {
        strong.push(`Pasted ${p.lines} lines / ~${comma(p.chars)} chars of brand-new code${p.intoEmpty ? ' into an empty editor' : ''} at ${fmtWhen(p.t)}, most of the final program.`);
      }
      const otherPastes = realPastes.filter((p) => !bigPastes.includes(p));
      let supportPaste = false;
      for (const p of otherPastes) {
        const share = r.finalNonSpace ? p.chars / r.finalNonSpace : 0;
        if (p.chars >= T.pasteMediumChars && share >= T.pasteMediumShare) medium = true;
        else if (p.chars >= T.pasteSupportChars) supportPaste = true;
        notes.push(`Pasted ${p.lines} lines (~${comma(p.chars)} chars) of new code at ${fmtWhen(p.t)}${share >= 0.2 ? `, about ${Math.round(share * 100)}% of the final program` : ''} (lines not seen earlier in the student's history).`);
      }

      const runsPer1000 = r.typed ? (r.runs * 1000) / r.typed : null;
      const pace = r.activeMinutes ? r.finalChars / r.activeMinutes : 0;
      r.runsPer1000 = runsPer1000 == null ? null : Math.round(runsPer1000 * 10) / 10;
      r.pace = Math.round(pace);

      const weak = [];
      if (r.steady >= T.steadyCount) support.push(`Sustained steady output: ${r.steady} one-minute autosaves each adding ${T.steadyChars}+ chars`);
      if (r.corr != null && r.corr >= T.topDownCorr && r.finalNonSpace >= T.topDownMinChars) weak.push(`Written almost strictly top-to-bottom (line-order correlation ${r.corr.toFixed(2)})`);
      const lowTest = r.typed >= T.lowTestMinTyped && runsPer1000 < T.lowRunsPer1000;
      const littleDel = r.typed >= T.littleDeleteMinTyped && r.deleted / r.typed < T.littleDeleteRatio;
      // Barely tested AND barely fixed anything: code that arrived working.
      if (lowTest && littleDel) medium = true;
      if (lowTest) support.push(`Low testing: ${r.runs} run${r.runs === 1 ? '' : 's'} for ~${k1(r.typed)} chars typed (${runsPer1000.toFixed(1)} per 1,000${runsRange ? '; ' + runsRange : ''})`);
      if (r.activeMinutes >= T.paceMinMinutes && pace > paceLimit) support.push(`High overall pace: ~${Math.round(pace)} chars per active minute over ${r.activeMinutes} min${paceRange ? ' (' + paceRange + ')' : ''}`);
      if (littleDel) support.push(`Little trial-and-error: deleted only ${Math.round((r.deleted / r.typed) * 100)}% as much as typed`);
      if (supportPaste) support.push('New-code paste(s) of 600+ chars (see column E)');
      for (const w of r.wipes) {
        if (w.fast) support.push(`Deleted nearly all code then retyped it fast (${fmtWhen(w.t)}, -${comma(w.chars)} chars)`);
        else notes.push(`Restarted from scratch at ${fmtWhen(w.t)}${w.rebuilt ? ' and rebuilt at normal pace' : ''}, not counted.`);
      }
      const inlineShare = r.comments ? r.inlineComments / r.comments : 0;
      if (r.comments >= T.inlineMinComments && inlineShare >= T.inlineRatio) weak.push(`${r.inlineComments} of ${r.comments} comments typed in-line with the code (weak on its own)`);
      if (r.constructs.length) weak.push(`Constructs uncommon for this unit: ${r.constructs.join(', ')} (weak on its own)`);

      for (const u of r.undos) notes.push(`Large drop/restore at ${fmtWhen(u.t)} looks like an undo, not counted.`);
      for (const x of r.restores) notes.push(`+${comma(x.chars)} chars at ${fmtWhen(x.t)} was the student's own earlier code coming back, not counted.`);

      if (strong.length) r.level = 'High';
      else if (medium || support.length >= 3) r.level = 'Medium';
      else if (support.length >= 1) r.level = 'Low';
      else r.level = 'None noted';

      // Column E gets the specific events; if there are none, the supporting
      // indicators move there and column F keeps only what is left.
      const evidence = strong.concat(notes);
      if (evidence.length) {
        r.evidence = evidence.join(' ');
        r.indicators = support.concat(weak).join('; ');
      } else if (support.length) {
        r.evidence = support.join('; ') + '.';
        r.indicators = weak.join('; ');
      } else {
        r.evidence = 'No concerns from the replay data.';
        r.indicators = weak.join('; ');
      }
      r.firstSaveText = fmtStamp(r.firstSave);
      r.lastSaveText = fmtStamp(r.lastSave);
    }
    const order = { High: 0, Medium: 1, Low: 2, 'None noted': 3 };
    results.sort((a, b) => order[a.level] - order[b.level] || (a.section || '').localeCompare(b.section || '') || (a.name || '').localeCompare(b.name || ''));
    return { results, classStats: cls, thresholds: T };
  }

  // When a review covers several assignments (e.g. a choice of two projects), a student
  // who only has starter code in one of them is listed under the one they worked on.
  function analyzeAll(students) {
    const hasWork = (s) => s.events.some((e) => !isStarter(e));
    const worked = new Set(students.filter(hasWork).map((s) => s.userId));
    const listed = new Set();
    const kept = students.filter((s) => {
      if (hasWork(s)) return true;
      if (worked.has(s.userId) || listed.has(s.userId)) return false;
      listed.add(s.userId);
      return true;
    });
    const out = finalize(kept.map(analyzeStudent));
    out.skippedEmpty = students.length - kept.length;
    return out;
  }

  root.IntegrityAnalyze = { analyzeAll, analyzeStudent, finalize, thresholds: T, fmtStamp, _lineDiff: lineDiff, _spearman: spearman };
})(typeof globalThis !== 'undefined' ? globalThis : this);

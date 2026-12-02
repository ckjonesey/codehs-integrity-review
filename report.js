// Builds the workbook sheets from analysis results.
(function (root) {
  'use strict';
  const LEVELS = ['High', 'Medium', 'Low', 'None noted'];

  function levelStyle(level) { return level === 'None noted' ? 'None' : level; }

  function buildSheets(analysis, meta, priorFlags) {
    const { results, classStats, thresholds: T } = analysis;
    priorFlags = priorFlags || {};

    const header = ['Student', 'Section', 'Assignment', 'Concern Level', 'Issues Observed (key evidence)', 'Other Indicators',
      'Prior Flags', 'Saves', 'Runs', 'Paste Events', 'Final Code (chars)', 'Active Minutes', 'Line-Order Corr.',
      'First Save', 'Last Save', 'Teacher Follow-up Notes'];
    const findings = [header.map((h) => ({ v: h, style: 'header' }))];
    for (const r of results) {
      findings.push([
        { v: r.name, style: 'bold' }, r.section, r.assignment, { v: r.level, style: levelStyle(r.level) },
        { v: r.evidence, style: 'wrap' }, { v: r.indicators, style: 'wrap' },
        { v: (priorFlags[r.userId] || []).join('; '), style: 'wrap' },
        r.saves, r.runs, r.pastes, r.finalChars, r.activeMinutes, r.corr == null ? '' : r.corr,
        r.firstSaveText || '', r.lastSaveText || '', '',
      ]);
    }

    // Summary counted from the rows themselves, so it always matches.
    const sections = [...new Set(results.map((r) => r.section))].sort();
    const summary = [[{ v: 'Concern Level', style: 'header' }].concat(sections.map((s) => ({ v: s, style: 'header' })), [{ v: 'Total', style: 'header' }])];
    for (const lvl of LEVELS) {
      const row = [{ v: lvl, style: levelStyle(lvl) }];
      let total = 0;
      for (const s of sections) {
        const c = results.filter((r) => r.section === s && r.level === lvl).length;
        row.push(c); total += c;
      }
      row.push(total);
      summary.push(row);
    }
    const totalRow = [{ v: 'Total', style: 'bold' }];
    for (const s of sections) totalRow.push(results.filter((r) => r.section === s).length);
    totalRow.push(results.length);
    summary.push(totalRow);

    const fmt = (x, d) => (x == null ? 'n/a' : x.toFixed(d));
    const how = [
      [{ v: 'How these findings were produced', style: 'title' }],
      [''],
      [{ v: `Source: CodeHS Academic Integrity > Code Timeline, pulled ${meta.pulledAt} by the CodeHS Integrity Review extension.`, style: 'wrap' }],
      [{ v: 'Pages reviewed:', style: 'bold' }],
    ];
    for (const p of meta.pages) how.push([{ v: `• ${p.section} — ${p.assignment} (${p.students} students, ${p.snapshots} snapshots)`, style: 'wrap' }]);
    how.push(['']);
    how.push([{ v: 'Each snapshot (autosave, run, paste, submit) was compared to the one before it. Lines were compared by content, so moving or re-pasting a student\'s own earlier code is not counted as new code.', style: 'wrap' }]);
    how.push(['']);
    how.push([{ v: 'Strong indicators (any one = High)', style: 'bold' }]);
    how.push([{ v: `Auto-typer fingerprint (indentation stacking): the editor auto-indents each new line. A tool that types code for the student also types the indentation, so the indentation keeps climbing line after line (flagged at ${T.stackIndent}+ spaces, climbing ${T.stackRise}+ spaces over lines that never step back). A person would see and fix this right away.`, style: 'wrap' }]);
    how.push([{ v: `Inhuman typing speed: ${T.burstChars}+ characters added in back-to-back intervals at ${T.burstRate}+ chars/min with NO paste event, while the program grows. Auto-typer extensions type into the editor, so CodeHS doesn't log a paste. Edits to existing lines count only the characters changed. A single fast interval is treated as a possible unlogged paste (Medium). An instant restore of the student's own earlier code (undo) is not counted.`, style: 'wrap' }]);
    how.push([{ v: `Sustained auto-typing pattern: ${T.autoTypeStreak}+ straight one-minute autosaves each adding ${T.steadyChars}+ chars with no runs in between, by a student with under ${T.autoTypeMaxRunsPer1000} runs per 1,000 chars typed overall. Typing tools set to a 'human' speed produce this metronome pattern.`, style: 'wrap' }]);
    how.push([{ v: `Large paste of brand-new code: a paste of ${T.bigPasteChars}+ chars of lines that never appeared earlier in the student's history, making up at least ${Math.round(T.bigPasteShare * 100)}% of the final program. A new-code paste of ${T.pasteMediumChars}+ chars that is ${Math.round(T.pasteMediumShare * 100)}%+ of the final program makes a student Medium; one of ${T.pasteSupportChars}+ chars is a supporting indicator; ${T.pasteNewChars}+ chars is noted.`, style: 'wrap' }]);
    how.push(['']);
    how.push([{ v: 'Medium-level indicators', style: 'bold' }]);
    how.push([{ v: 'Barely tested AND barely fixed anything (both Low testing and Little trial-and-error below): code that arrived working. Also a large new-code paste, a single fast interval of 500+ chars with no paste (possible unlogged paste), or 3+ supporting indicators.', style: 'wrap' }]);
    how.push(['']);
    how.push([{ v: 'Supporting indicators (1–2 = Low)', style: 'bold' }]);
    how.push([{ v: `Sustained steady output: ${T.steadyCount}+ one-minute autosaves each adding ${T.steadyChars}+ characters.`, style: 'wrap' }]);
    how.push([{ v: `Low testing: fewer than ${T.lowRunsPer1000} Runs per 1,000 characters typed (edits count only the characters changed), for students who typed ${T.lowTestMinTyped}+ characters. This class: middle half ${fmt(classStats.runsP25, 1)}–${fmt(classStats.runsP75, 1)} runs per 1,000.`, style: 'wrap' }]);
    how.push([{ v: `High overall pace: final characters per active minute above ${T.paceFactor}× the class 75th percentile (and above ${T.paceFloor}). This class: middle half ${fmt(classStats.paceP25, 0)}–${fmt(classStats.paceP75, 0)} chars per active minute. Active minutes count gaps up to ${T.breakGapMin} minutes.`, style: 'wrap' }]);
    how.push([{ v: `Little trial-and-error: deleted less than ${Math.round(T.littleDeleteRatio * 100)}% as much as typed (${T.littleDeleteMinTyped}+ chars typed).`, style: 'wrap' }]);
    how.push([{ v: 'Deleted all, then retyped fast: code dropped to under 20% of its size and fast typing followed within 30 minutes. A normal restart, or an undo, is noted but not counted.', style: 'wrap' }]);
    how.push(['']);
    how.push([{ v: 'Weak indicators (listed, never change the level)', style: 'bold' }]);
    how.push([{ v: `Top-to-bottom writing: Spearman correlation between where each final line sits and when it first appeared is ${T.topDownCorr}+ (programs with ${T.topDownMinChars}+ non-space chars). Many honest students also write this way.`, style: 'wrap' }]);
    how.push([{ v: `Comments typed in-line: ${Math.round(T.inlineRatio * 100)}%+ of comments appeared at the same time as or before the code beneath them. Common among honest students.`, style: 'wrap' }]);
    how.push([{ v: 'Constructs uncommon for an intro unit: docstrings, classes, __main__ guards, lambda, banner comments.', style: 'wrap' }]);
    how.push(['']);
    how.push([{ v: `Pastes removed again within ${T.pasteTransientMin} minutes are noted, not counted. When a review covers more than one assignment (e.g. a choice of projects), a student is listed under the one they worked on; ${meta.skippedEmpty || 0} starter-code-only entries were left out.`, style: 'wrap' }]);
    how.push(['']);
    how.push([{ v: 'Prior Flags: concern levels from earlier runs of this extension on this computer (other assignments only).', style: 'wrap' }]);
    how.push(['']);
    how.push([{ v: 'Concern levels are a triage, not a verdict. Snapshots are about one per minute; confirm in Code Replay (keystroke level) at the times in column E before talking to a student.', style: 'bold' }]);

    return [
      { name: 'Findings', rows: findings, freezeHeader: true, autoFilter: true,
        columns: [{ width: 26 }, { width: 22 }, { width: 22 }, { width: 12 }, { width: 70 }, { width: 50 }, { width: 28 }, { width: 7 }, { width: 7 }, { width: 8 }, { width: 10 }, { width: 9 }, { width: 9 }, { width: 17 }, { width: 17 }, { width: 30 }] },
      { name: 'Summary', rows: summary, columns: [{ width: 16 }].concat(sections.map(() => ({ width: 24 })), [{ width: 8 }]) },
      { name: 'How to Read', rows: how, columns: [{ width: 130 }] },
    ];
  }

  root.IntegrityReport = { buildSheets, LEVELS };
})(typeof globalThis !== 'undefined' ? globalThis : this);

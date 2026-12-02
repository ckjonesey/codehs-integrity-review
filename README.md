# CodeHS Integrity Review (Chrome extension)

Runs the AP CSP academic-integrity review inside CodeHS and exports the same
Findings / Summary / How to Read workbook as the manual reviews.

## Before you use it

- **A flag is a reason to look closer, not proof.** Every finding links to the
  student's Code History so you can check the evidence yourself. Talk with
  the student before deciding anything.
- **It was tuned on one school's AP CSP classes** (two Python projects). Other
  courses, languages or assignment sizes may need different thresholds; they
  are all at the top of `analyze.js`.
- **You need a CodeHS teacher account** with access to Academic Integrity →
  Code Timeline for the sections you review. The extension only sees what
  your account can see.
- **The Excel files it makes contain student names.** Store them the way your
  school requires for student records.
- It reads CodeHS pages that CodeHS can change at any time (see "If it
  breaks"). It is not made by or affiliated with CodeHS.

## Install (once)

1. Download this repository (**Code → Download ZIP** on GitHub) and unzip it
   somewhere permanent. Chrome loads it from that folder, so don't delete it.
2. In Chrome, go to `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose this folder.

To update: replace the folder's files with the new download, click the reload
arrow on the extension's card, then refresh any open CodeHS tabs. Do the same
after editing any file. The panel header shows the version that's running.

## Use

1. In CodeHS, open **Academic Integrity → Code Timeline**.
2. Pick a section and assignment with the CodeHS menus.
3. Click **Integrity Review** (bottom right) → **Add this page**.
4. Repeat for each section of that assignment (e.g. all four AP CSP rosters).
   Students are compared against everyone in the list, so review one
   assignment's sections together.
5. Click **Run review**. Results appear in the panel, highest concern first.
   Student names open that student's Code History.
6. Click **Download Excel**.

## What it checks

Strong (any one = High): indentation stacking (auto-typer fingerprint),
sustained 300+ chars/min added with no paste event while the program grows,
7+ straight minutes of steady typing with no runs by a student who barely
tests ("human-speed" auto-typer), a large paste of brand-new code that makes
up most of the program.

Medium: barely tested AND barely fixed anything (both below), a new-code
paste of 500+ chars that is 35%+ of the program, a single fast interval of
500+ chars with no paste (possible unlogged paste), or 3+ supporting.

Supporting (1–2 = Low): sustained steady output, low testing (under 2.5 runs
per 1,000 chars typed), high pace vs. the class, little trial-and-error
(deleted under 20% as much as typed), a 600+ char new-code paste, deleting
everything then retyping it fast.

Edits to existing lines count only the characters changed, so tweaking
numbers in draw calls doesn't look like typing. Normal restarts, undos and
pastes removed within 2 minutes are noted, not counted. When one review covers
two assignments (e.g. 5.9.9 or 5.9.10), each student is listed under the one
they worked on.

Checked against two manual reviews of AP CSP Python projects:
- A turtle-graphics project (43 students, about 12,600 snapshots): the same
  4 High and the same Medium as the manual review.
- A two-option unit project (44 students): the same 6 evidence-based High
  and all 4 Medium. The manual review's other 4 High had only weak evidence;
  the extension rates 2 of them Medium and 2 lower.

Weak (listed only): top-to-bottom writing, comments typed in-line,
uncommon constructs (docstrings, classes, `__main__`, lambda, banner comments).

Undos and re-pasting a student's own earlier code are noted but not counted.
All thresholds are at the top of `analyze.js` (`const T = {...}`).

## Privacy

Everything runs in your browser using your CodeHS login. Nothing is sent
anywhere except the CodeHS pages the panel reads. Prior concern levels are
kept in this Chrome profile only (Settings → Forget saved prior flags).

## If it breaks

It reads CodeHS's Code Timeline page and its `/code_timeline/snapshots`
request. If CodeHS changes either one, the panel shows "No timeline data
found" or a failed request; the fix is in `parseTimeline` / `fetchSnapshots`
in `content.js`.

## Files

- `manifest.json` – extension definition
- `content.js` – panel, data loading, download
- `analyze.js` – all indicators and concern levels
- `report.js` – workbook sheets
- `xlsx.js` – Excel file writer (no outside libraries)
- `panel.css` – panel styling

## License

MIT. See `LICENSE`.

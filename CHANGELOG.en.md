# Changelog

The full version history. The README only keeps the most recent versions; new ones move here.

## 1.15.0

- **Text answers (short answer / free response) stop for your review before they go in — and you can edit them.**
  These are the most subjective answers and the least changeable once submitted. The card now shows an editable box:
  fix the wording, hit **Submit**, and the edited text is written back to the page first; hit **Don't submit** to
  leave it alone. On by default; switch it off in Settings ("Show text answers before turning them in").
- **No more `**bold**` leftovers in answers.**
  The site's answer box is plain text, so `**Because**` used to show up as a row of asterisks. Answers to text
  questions now have bold, italic, list markers, inline-code backticks and heading markers stripped before they
  reach the page; code and fill-in-the-blank answers are left exactly as they are (a blank's spelling matters, and
  `**` inside code can be real code).
- **Code questions can be rewritten several times, not just once.**
  Every rewrite gets the previous failure (expected / actual output, timeout, error) together with
  "this is attempt #N (retry #N)", so the model amends the previous version instead of starting
  from scratch. The cap lives in Settings (1–6, default 3); the button is labelled "Let AI rewrite (retry #N)" and
  the card says how many rewrites are left. Once they run out only "Submit anyway" and "Don't submit" remain.
- **Timeouts and runtime errors are told apart.**
  The site marks everything that did not pass as FAILED. Each failing case is now tagged **wrong output**,
  **timeout** or **runtime error**, and the card header summarises it ("1 wrong output, 1 timed out"). The type is
  read from the class and badge text (Timeout / Timed Out / Error) and, when that says nothing, from the expanded
  details (`Execution timed out`, `Traceback … NameError`). The same information is handed to the rewrite.
- **Coding questions without a Tests button are verified too.**
  Those used to go "generate → submit", i.e. unverified. The script now uses the IDE's blue **Run code**: it runs the
  program and compares the console output with the expected output written in the lesson, line by line — a match
  submits as usual, while a mismatch, an exception or a run that never finishes is laid out on the card and waits for
  you. When the lesson states no expected output the script does not guess; it asks whether to submit.
- **New setting "Confirm before submitting anything"** (off by default).
  Applies to multiple choice, fill-in-the-blank and code too: the script fills everything in and waits for your click.
- **A page switch mid-flow can no longer submit the answer on another question.**
  The site is a single-page app, so switching items only goes through history. The flow records the current page and
  checks it at every step; if it changed, everything stops with an explanation. Right before submitting it confirms
  the question is still on the page (when React re-renders and replaces the node, the question is found again by its
  prompt; if it cannot be found, nothing is submitted).
- 333 unit checks passing / 0 failing; 30 browser UI checks passing.

## 1.14.3

- **Code questions get a second verification: the site IDE's orange "Tests" button runs the unit tests first.**
  Code questions used to go "generate → submit", so a wrong program got submitted — and **a submitted answer
  cannot be changed**. Now the script clicks the site's Tests button after writing the code:
  - everything passes → it submits as usual;
  - something fails → the **details of every failing case** are laid out on the card (case name, description,
    **expected output**, **actual output**, notes) and the script **does not retry on its own** — it waits for you.
- **The error details are collapsible** (closed by default; click "Show error details" to open), with three choices
  right on the card:
  - **Let AI rewrite (attempt #2)** — the expected/actual difference is fed to the model, and the rewrite prompt says
    plainly that this is the **second retry (retry #2)**, so the model amends the previous version instead of
    starting over;
  - **Submit anyway**;
  - **Don't submit**.
  After the rewrite the tests run once more; if they still fail you are asked again — no automatic retrying.
- **New setting "Verify code with the site's Tests"** (on by default).
  Turn it off to skip the test run and submit straight away — handy when you want to save time.
- Measured on a real page (2026-11-10, the Countdown Fix exercise): click Tests → summary in about 3–4 s →
  View Results → click the failing case → expand it for expected/actual/notes; the whole verification takes
  about 6–7 s.

## 1.14.2

- **Fixes code questions losing the whole program.**
  Reported in real testing: the exercise asks you to fill in a blank
  ```
  for i in _____(7):
    print("Go Team Go!")
  ```
  and the plugin wrote just `range` into the editor — **wiping the rest of the code**.
  The cause was the system prompt: it used to say "write complete code per the function name
  the question asks for", which a "complete the blank" exercise made the model read as
  "answer the blank only".
  The prompt now says it plainly:
  > For code questions, output the whole program: keep the code the question gave you, fill the
  > blank in, and output the whole thing — even if the question only asks you to fill one blank,
  > do not reply with just that piece.

  The answer schema now reads `code: the full runnable program (keep the indentation and the
  original code)`.
- **One more safety net**: if the model *still* replies with only that piece, the plugin splices it
  back into the original code (`for i in _____(7):` + `range` → `for i in range(7):`) instead of
  overwriting the whole program with a fragment. Only short fragments (a name, a call, a string)
  are spliced — a full program or a statement is left alone.
- **New setting "Wait after writing code (seconds)"** (3–10 s, 5 by default).
  After the code is typed into the editor the script waits for the page to sync it before
  submitting; otherwise the site thinks the program is not ready and pops up a warning that
  blocks the remaining questions.

## 1.14.1

- **Fixes "Complete this page" stopping after the first question** — the rest were reported as
  *already submitted — skipped*, although they had **not** been submitted.
  v1.13.0 had two wrong signals for "has this question been submitted?":
  - **the status word was looked up too widely**: after a question is submitted, the status word
    (`Review pending` / `View grade`) appears inside **that question's own node** — but the question's
    *parent* is the whole courseware body, which holds **other questions'** status words.
    Searching the parent too meant that, as soon as question 1 was submitted, every later question
    picked up its `Review pending` and was treated as done. Now only the question's own node counts.
  - **"the button is disabled" was read as "already submitted"**: the site also disables
    `Submit Answer` while the answer is empty (that is literally the rule), and the progress-panel
    badge flips to *Needs grading* as soon as any one question is submitted.
    Together those two wiped out every remaining unanswered question. The badge is now only used as a hint.
- Measured on the real site (2026-11-10): once an answer is filled in, `Submit Answer` unlocks normally
  (`disabled: true → false`) — **the site does not lock the whole page**, so "Complete this page" can
  now work its way through every question.
- Answer generation now only covers the questions that have not been submitted yet, so finished questions
  no longer cost tokens.
- The "the submit button stayed disabled" error now mentions the page's current state (awaiting grading?),
  so it is clear whether the site rejected the answer or the page is locked.

## 1.14.0

- **"Summary" and "Chat" are now a single "Chat" tab.**
  The quick-study notes used to live on a tab of their own. Now pressing **Summarize page** puts them in the chat as a reply:
  - a copy button sits right under the notes, so you can grab the whole thing in one click;
  - the summary stays in the chat context, so follow-up questions can build on it;
  - the separate *Summary* tab is gone — the chat keeps a single **Summarize page** button at the top.
- **The three buttons on the answer tab now show up in order.**
  At first only **Scan page** is there; **Generate all** appears once there are questions to answer, and **Fill all** once there are answers to fill in. You only ever see the step you can actually take next.
  **Scan page** stays put, so rescanning is always one click away.
- **The "Expand all" button is gone.**
  It toggled every question at once, which gets confusing as soon as there are more than a couple of them; the arrow on each card is clearer.
- **Answers and page summaries now have separate token budgets.**
  Settings gained *Max tokens (page summary)* (4096 by default), and the old *max tokens* is now *Max tokens (answers)* (2048 by default).
  A page summary takes a lot more words than an answer, and keeping the budgets apart stops a long summary from eating the room your answers need.
- The README now has an **Updating** section: toolbar icon → expand the script → **Edit** → **Settings** → **Updates** → **Check for userscripts updates**.

## 1.13.0

- **Already-submitted pages are now skipped instead of failing.**
  Once a question is handed in, the site moves it to `Needs grading` or `Graded`, and
  *Submit Answer* stays **disabled** for good (`disabled` comes from the page's `canSubmit`).
  The script used to wait for the button to unlock and end with "the submit button stayed disabled",
  which looks like a bug but simply means there was nothing left to submit.
  It now recognises the state first:
  - the question's own submit bar shows `Review pending` / `View grade` / `Unsubmit` → that question is in;
  - the progress panel badge says `Needs grading` / `Graded` and the question's button is inert → same.
  When it recognises it, it **fills nothing and never touches the button** — it just says
  "this one was already submitted" and marks the card "already submitted — skipped".
- If the whole page is already in, the model is not even called (no wasted tokens): the script says
  "this page was already submitted — nothing to submit".
- "Fill all" also skips questions that are already in, so their stored answers are left alone.

## 1.12.3

- **Fixes the two errors that broke answering**: *Submit button is still disabled* and *The model did not return parseable JSON*.
  - Before submitting, the script no longer looks at the button once: it waits until the page really accepts the answer (in the site, an enabled button means `selectedChoices` is non-empty — the only signal the page gives). If the page missed the first click, the option is clicked again.
  - Selecting an option no longer falls back to "assign `.checked` and dispatch events" — that also rewrites React's internal value tracker, so the next real click is discarded as "value unchanged" and the site state never changes. It now performs a real click and verifies the result.
  - The submit button is looked up again every time, so a node React has already replaced is never reused.
- **Output budget raised**: `max_tokens` for a multiple-choice question goes from 120 to 1024 (`max_tokens` is only a ceiling — a bigger one does not make the model write more). Reasoning models used to spend the whole budget thinking, leaving the answer empty, which is exactly what produced "did not return parseable JSON".
- A failed parse now retries once with a bigger budget; JSON cut off mid-way is repaired; a top-level array is accepted.
- Errors now say what actually happened: empty content, output truncated by `max_tokens`, or simply not JSON.
- Fixed the model-parameter fallback chain: when dropping `response_format` failed a second time, the reasoning-model fallback was unreachable.

## 1.9.1

- Human-like typing gained an "average typing speed" slider (15–120 WPM).
- The expand button on an answer card now makes the whole top area clickable (including Enter/Space).

## 1.9.0

- **New "human-like typing" for code questions** — it types into the editor character by character (random pace, pauses at line ends, other human-ish details), so the collaboration stream shows many small increments instead of one big replacement; can be turned off in settings.

## 1.8.1

- Fixed the double-layered tab highlight (the active tab's own background is gone).
- Fixed the fake slide-in animation of the tab bar when switching languages.

## 1.8.0

- Added animations and a toggle for them in settings.
- JSON output mode and console logs moved into advanced settings.
- Adjusted the scrollbar position.

## 1.7.1

- Fixed the text/slider misalignment on the language switch.
- Fixed the summary still mixing in Chinese in English mode; answers follow the output language, explanations follow the explanation language.

## 1.7.0

- Added the Chinese/English switch.
- Removed the stray "–" button.
- Restructured settings with an "Advanced" section.
- The summary tab now streams.

## 1.6.0

- Added the "Summary" tab.
- `⌥J` works on Mac.
- The round button can be dragged when collapsed.
- The title bar switched to a vector icon.

## 1.5.0

- **Automatic updates for students**.
- Automatic retry on failed requests.
- Token usage and a "Stop" button in the footer.
- Added `scripts/build.mjs` with CI checking the bundle against src.

## 1.4.0

- Streaming chat replies and a draggable panel.
- Added a "hide panel" setting.
- Added an English README.

## 1.3.0

- **Markdown rendering in chat**.
- One-click copy for chat code blocks and answer cards.
- Scan results can be expanded.
- More provider models.

## 1.2.0

- Fixed model-name detection.

## 1.1.0

- Fixed the coding exercise page not being scanned.

## 1.0.0

- **First release**.

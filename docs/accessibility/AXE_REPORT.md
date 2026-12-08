# Accessibility report: axe-core

- **Tool:** axe-core 4.14.1, injected into headless Chrome through the DevTools protocol.
- **Target:** the pages of this commit served by the app locally (`npm start`, port 8080) on 8 Dec
  2026 at 12:50 IST, the same files the live deployment serves. The first run, on the live site at
  11:42 IST, also found 0 violations. The check only loaded the pages and created no data.
- **Rules:** WCAG 2.0, 2.1 and 2.2 at levels A and AA (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`,
  `wcag22aa`), plus axe best practices.
- **Raw results:** [axe-results.json](axe-results.json) holds the violations, the items that need
  review (with targets) and the passed rule ids for every run.

## Result: 0 violations

| Page        | Viewport            | Violations | Rules passed | Needs review                 |
| ----------- | ------------------- | ---------- | ------------ | ---------------------------- |
| `/`         | desktop 1280 × 1000 | **0**      | 47           | color-contrast (16 elements) |
| `/app.html` | desktop 1280 × 1000 | **0**      | 41           | none                         |
| `/`         | mobile 390 × 844    | **0**      | 48           | color-contrast (12 elements) |
| `/app.html` | mobile 390 × 844    | **0**      | 41           | none                         |

## Items axe could not decide

axe marks an item "needs review" when it cannot compute the answer itself. These are not failures.

- **color-contrast on `/`.** The hero, "how it works" and comparison sections draw text over an
  image or a gradient. axe reports "background color could not be determined", so it cannot
  measure contrast there. The colour pairs behind that text are checked by
  `tests/frontend/contrast.test.js`: every text colour must reach 4.5:1 on each background it is
  used on, and focus rings and field borders must reach 3:1.
- **`/app.html` has nothing left to review.** The first run flagged the Manage drawer, an `<aside>`
  with `role="dialog"`. It is now a `<div>` with the same `role="dialog"`, `aria-modal="true"` and
  `aria-labelledby`, so the role is allowed and nothing else changed.

## Other accessibility checks in the test suite

| Check                                                                                      | Test                                                            |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| Text colours reach 4.5:1 on every background they are used on; focus rings and borders 3:1 | `tests/frontend/contrast.test.js`                               |
| Each page has a language, a skip link, one `main` and one `h1`                             | `tests/frontend/pages.test.js`                                  |
| Fields have labels, buttons have a type, images have alt text, headings never skip a level | `tests/frontend/pages.test.js`                                  |
| Pages never write HTML strings, so markup in data stays text                               | `tests/integration/pages.test.js`, `tests/frontend/dom.test.js` |
| Videos appear only with captions or a transcript, muted, and never autoplay                | `tests/frontend/media.test.js`                                  |

// Live demos on the landing page: each public demo server with real questions to ask it.
import { api } from '/js/firebase-client.js';
import { byId, h } from '/js/lib/dom.js';
import { answerView } from '/js/lib/answer.js';
import { DEMO_QUESTIONS } from '/js/lib/demo-questions.js';
import { loadManifest, mediaElements, mediaSlot } from '/js/lib/media.js';
import { errorText, statusWriter, urlRow } from '/js/lib/ui.js';

const say = statusWriter('demo-status');

/** Media slot for each demo server. */
const DEMO_MEDIA = Object.freeze({
  'demo-skyroute': 'impact-airways',
  'demo-glow': 'impact-d2c',
  'demo-exchange': 'impact-exchange',
});

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function answerTable(view, label) {
  return h(
    'div',
    { class: 'table-wrap', tabindex: 0, role: 'region', 'aria-label': `Rows for: ${label}` },
    h(
      'table',
      { class: 'data' },
      h(
        'caption',
        null,
        view.more
          ? `First ${view.rows.length} of ${view.rows.length + view.more} rows`
          : plural(view.rows.length, 'row'),
      ),
      h(
        'thead',
        null,
        h(
          'tr',
          null,
          view.columns.map((c) => h('th', { scope: 'col' }, c)),
        ),
      ),
      h(
        'tbody',
        null,
        view.rows.map((row) =>
          h(
            'tr',
            null,
            row.map((v) => h('td', null, v)),
          ),
        ),
      ),
    ),
  );
}

async function ask(demo, question, box) {
  box.setAttribute('aria-busy', 'true');
  box.replaceChildren(h('p', { class: 'hint' }, `Asking: ${question.label}`));
  const started = performance.now();
  try {
    const run = await api(
      `/api/demos/${encodeURIComponent(demo.id)}/tools/${encodeURIComponent(question.tool)}/run`,
      { method: 'POST', body: { args: question.args }, signedIn: false },
    );
    const ms = Math.round(performance.now() - started);
    const view = answerView(run);
    box.replaceChildren(
      h('p', { class: 'answer-q' }, question.label),
      h('p', { class: view.error ? 'problem' : 'answer-summary' }, view.summary),
      view.rows.length > 0 && answerTable(view, question.label),
      h(
        'p',
        { class: 'source' },
        [`Tool: ${run.tool}`, view.source && `Source: ${view.source}`, `${ms} ms, measured here`]
          .filter(Boolean)
          .join(' · '),
      ),
      view.masked && h('p', { class: 'hint' }, view.masked),
    );
  } catch (failure) {
    box.replaceChildren(h('p', { class: 'problem' }, errorText(failure)));
  } finally {
    box.removeAttribute('aria-busy');
  }
}

function demoCard(demo, manifest) {
  const media = mediaSlot(manifest, DEMO_MEDIA[demo.id]);
  const questions = DEMO_QUESTIONS[demo.id] ?? [];
  const box = h('div', { class: 'answer-box', 'aria-live': 'polite' });
  const labelId = `ask-${demo.id}`;
  return h(
    'li',
    { class: 'card' },
    media &&
      h('figure', { class: 'media' }, h('div', { class: 'media-frame' }, ...mediaElements(media))),
    h('h3', null, demo.name),
    h('p', null, demo.purpose),
    h(
      'p',
      { class: 'facts-line' },
      [
        plural(demo.datasets, 'table'),
        plural(demo.documents, 'document'),
        `${demo.publicTools} public tools`,
      ].join(' · '),
    ),
    urlRow(`${demo.name} public link`, demo.publicUrl, say),
    questions.length > 0 && [
      h('p', { class: 'ask-label', id: labelId }, 'Ask it something:'),
      h(
        'ul',
        { class: 'questions', 'aria-labelledby': labelId },
        questions.map((question) =>
          h(
            'li',
            null,
            h(
              'button',
              {
                type: 'button',
                class: 'question',
                on: { click: () => ask(demo, question, box) },
              },
              question.label,
            ),
          ),
        ),
      ),
      box,
    ],
  );
}

/** Loads the public demos into the landing page. */
export async function initDemos() {
  try {
    const [{ demos }, manifest] = await Promise.all([
      api('/api/demos', { signedIn: false }),
      loadManifest(),
    ]);
    byId('demo-list').replaceChildren(
      ...demos.filter((demo) => demo.publicUrl).map((demo) => demoCard(demo, manifest)),
    );
  } catch {
    say('Could not load the live demos. Refresh the page to try again.');
  }
}

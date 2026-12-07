// Interactive live demo inside the "What is MCP, in plain words" diagram.
import { api } from '../firebase-client.js';
import { answerView } from '../lib/answer.js';
import { DEMO_QUESTIONS } from '../lib/demo-questions.js';
import { byId, h } from '../lib/dom.js';
import { errorText } from '../lib/ui.js';

/**
 * Picks the primary SkyRoute delayed-flights demo question cleanly from `DEMO_QUESTIONS`.
 * @param {Record<string, Array<{ label: string, tool: string, args: object }>>} [questionsMap]
 */
export function pickDiagramQuestion(questionsMap = DEMO_QUESTIONS) {
  const skyroute = questionsMap['demo-skyroute'] ?? [];
  return (
    skyroute.find((q) => /delayed/i.test(q.label)) ??
    skyroute[0] ?? {
      label: 'Which flights are delayed the longest?',
      tool: 'search_flights',
      args: { limit: 5 },
    }
  );
}

/** Wires the question chip inside `#mcp-diagram` to run a real SkyRoute MCP tool call. */
export function initDiagramDemo() {
  const stage = byId('mcp-diagram');
  const askBtn = byId('diagram-ask');
  const out = byId('diagram-answer');
  const chip = byId('diagram-chip');
  if (!stage || !askBtn || !out) return;

  const q = pickDiagramQuestion();
  if (chip) chip.textContent = q.label;

  askBtn.addEventListener('click', async () => {
    askBtn.disabled = true;
    stage.classList.add('is-traveling');
    out.replaceChildren(h('p', { class: 'hint' }, 'Sending the question through the MCP server…'));
    const started = performance.now();
    // Keep the travelling animation on screen briefly; the timing shown is the real call's.
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const pause = new Promise((done) => setTimeout(done, reduced ? 0 : 900));
    try {
      const call = api(`/api/demos/demo-skyroute/tools/${encodeURIComponent(q.tool)}/run`, {
        method: 'POST',
        body: { args: q.args },
        signedIn: false,
      }).then((result) => ({ run: result, ms: Math.round(performance.now() - started) }));
      const [{ run, ms }] = await Promise.all([call, pause]);
      const view = answerView(run);
      out.replaceChildren(
        h('p', { class: 'answer-q' }, q.label),
        h('p', { class: view.error ? 'problem' : 'answer-summary' }, view.summary),
        view.rows.length > 0 &&
          h(
            'ul',
            { class: 'diagram-rows' },
            view.rows.slice(0, 4).map((row) => h('li', null, row.slice(0, 4).join(' · '))),
          ),
        h(
          'p',
          { class: 'source' },
          [`Tool: ${run.tool}`, view.source && `Source: ${view.source}`, `${ms} ms, live server`]
            .filter(Boolean)
            .join(' · '),
        ),
        view.masked && h('p', { class: 'hint' }, view.masked),
      );
    } catch (err) {
      out.replaceChildren(h('p', { class: 'problem' }, errorText(err)));
    } finally {
      askBtn.disabled = false;
      stage.classList.remove('is-traveling');
    }
  });
}

// The hero configurator: "Describe what your business needs AI to do" -> POST /api/plan ->
// a plan card the owner can take into the create step.
import { api } from '/js/firebase-client.js';
import { byId, h } from '/js/lib/dom.js';
import { attachMedia, loadManifest } from '/js/lib/media.js';
import {
  checkDescription,
  countText,
  normalizePlan,
  planRows,
  savePlan,
  sourceText,
} from '/js/lib/plan.js';
import { errorText, statusWriter } from '/js/lib/ui.js';

/**
 * Wires the configurator form and plan card.
 * @param {{ onUsePlan: (plan: object) => void }} options called after "Use this plan"
 */
export function initConfigurator({ onUsePlan }) {
  const form = byId('plan-form');
  const input = byId('plan-text');
  const error = byId('plan-error');
  const card = byId('plan-result');
  const submit = form.querySelector('button[type="submit"]');
  const say = statusWriter('plan-status');
  let current = null;

  const showError = (message) => {
    error.textContent = message;
    error.hidden = !message;
    input.setAttribute('aria-invalid', message ? 'true' : 'false');
  };

  const updateCount = () => {
    byId('plan-count').textContent = countText(checkDescription(input.value).count);
  };

  async function showHeroMedia(preset) {
    const figure = document.querySelector('.hero [data-slot]');
    if (!preset || !figure) return;
    figure.dataset.slot = `hero-${preset}`;
    attachMedia(figure.parentElement, await loadManifest());
  }

  function render(plan) {
    current = plan;
    byId('plan-title').textContent = `Suggested setup: ${plan.suggestedName}`;
    byId('plan-rows').replaceChildren(
      ...planRows(plan).map(({ label, value }) =>
        h('div', null, h('dt', null, label), h('dd', null, value)),
      ),
    );
    const explanation = byId('plan-explanation');
    explanation.textContent = plan.explanation;
    explanation.hidden = !plan.explanation;
    byId('plan-source').textContent = sourceText(plan);
    card.hidden = false;
    card.focus();
    showHeroMedia(plan.recommendedPreset);
  }

  input.addEventListener('input', () => {
    updateCount();
    if (!error.hidden) showError('');
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const check = checkDescription(input.value);
    if (!check.ok) {
      showError(check.message);
      input.focus();
      return;
    }
    showError('');
    submit.disabled = true;
    say('Working out a setup for your business…');
    try {
      const plan = normalizePlan(
        await api('/api/plan', {
          method: 'POST',
          body: { description: input.value },
          signedIn: false,
        }),
      );
      if (!plan) throw new Error('The suggestion could not be read. Please try again.');
      render(plan);
      say('Your suggested setup is ready.');
    } catch (failure) {
      say('');
      showError(errorText(failure));
    } finally {
      submit.disabled = false;
    }
  });

  byId('plan-use').addEventListener('click', () => {
    if (!current) return;
    const saved = savePlan(sessionStorage, current);
    onUsePlan(current, saved);
  });

  byId('plan-edit').addEventListener('click', () => input.focus());
  updateCount();
}

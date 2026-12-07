// The configurator's plan: checking the description, describing a plan in plain words, and
// handing it to the create wizard through sessionStorage (this tab only, never sent anywhere).

export const DESCRIPTION_MIN = 10;
export const DESCRIPTION_MAX = 500;
export const PLAN_KEY = 'agentcraft.plan';

/** Team names for each goal, as an owner would say them. */
export const TEAM_LABELS = Object.freeze({
  sales: 'Sales',
  marketing: 'Marketing',
  customers: 'Front desk and account managers',
  finance: 'Finance',
  operations: 'Operations (inventory, scheduling, fulfilment)',
  support: 'Customer support',
});

export const PRESET_NAMES = Object.freeze({
  skyroute: 'SkyRoute Airways (an airline: flights, bookings, members and complaints)',
  glow: 'Glow & Co. (a skincare brand: customers, orders, products and leads)',
  exchange: 'Demo Exchange Data (a market-data publisher: daily prices)',
});

/** The same cleaning the server applies: control characters out, whitespace collapsed. */
export const cleanDescription = (text) =>
  String(text ?? '')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Checks a description before it is sent.
 * @param {string} text
 * @returns {{ ok: boolean, count: number, message: string }}
 */
export function checkDescription(text) {
  const count = cleanDescription(text).length;
  if (count < DESCRIPTION_MIN) {
    return {
      ok: false,
      count,
      message: `Write at least ${DESCRIPTION_MIN} characters about your business and what AI should help with.`,
    };
  }
  if (count > DESCRIPTION_MAX) {
    return {
      ok: false,
      count,
      message: `Keep it under ${DESCRIPTION_MAX} characters. You can add details in the next steps.`,
    };
  }
  return { ok: true, count, message: '' };
}

/** "120 of 500 characters". */
export const countText = (count) =>
  `${count} of ${DESCRIPTION_MAX} characters${count < DESCRIPTION_MIN ? ` (at least ${DESCRIPTION_MIN})` : ''}`;

const GOAL_SET = new Set(Object.keys(TEAM_LABELS));
const PRESET_SET = new Set(Object.keys(PRESET_NAMES));
const COLUMN = /^[a-z][a-z0-9_]{0,39}$/;

const text = (value, max) =>
  typeof value === 'string' ? cleanDescription(value).slice(0, max) : '';

/**
 * A plan with only known fields and safe values, or null. Used for API answers and for
 * anything read back from storage (which the page does not control).
 * @param {unknown} raw
 */
export function normalizePlan(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const suggestedName = text(raw.suggestedName, 60);
  if (suggestedName.length < 2) return null;
  const list = (value) => (Array.isArray(value) ? value : []);
  return {
    suggestedName,
    purpose: text(raw.purpose, 160),
    goals: [...new Set(list(raw.goals).filter((g) => GOAL_SET.has(g)))],
    mode: raw.mode === 'public' ? 'public' : 'private',
    editableRecommended: raw.editableRecommended === true,
    recommendedPreset: PRESET_SET.has(raw.recommendedPreset) ? raw.recommendedPreset : null,
    suggestedColumns: list(raw.suggestedColumns)
      .filter((c) => typeof c === 'string' && COLUMN.test(c))
      .slice(0, 12),
    explanation: text(raw.explanation, 400),
    source: raw.source === 'gemini' ? 'gemini' : 'template',
  };
}

/**
 * The plan as labelled lines for the plan card.
 * @param {NonNullable<ReturnType<typeof normalizePlan>>} plan
 * @returns {{ label: string, value: string }[]}
 */
export function planRows(plan) {
  const rows = [
    { label: 'Purpose', value: plan.purpose || 'Answer your team’s questions about your data' },
    {
      label: 'Teams',
      value: plan.goals.length
        ? plan.goals.map((g) => TEAM_LABELS[g]).join(', ')
        : 'Everyone in your business',
    },
    {
      label: 'Who can use it',
      value:
        plan.mode === 'public'
          ? 'Anyone, for the answers you mark public. Everything else needs sign-in.'
          : 'Only people you invite. They sign in from their AI app.',
    },
    {
      label: 'Changes',
      value: plan.editableRecommended
        ? 'Your team can propose changes from the AI app. A person confirms each one.'
        : 'Read-only to start. You can allow changes later.',
    },
  ];
  if (plan.suggestedColumns.length) {
    rows.push({ label: 'Columns to include', value: plan.suggestedColumns.join(', ') });
  }
  if (plan.recommendedPreset) {
    rows.push({ label: 'Closest sample', value: PRESET_NAMES[plan.recommendedPreset] });
  }
  return rows;
}

/** Who wrote the suggestion, in words. */
export const sourceText = (plan) =>
  plan.source === 'gemini'
    ? 'Suggested by AI from your description. Check it before you use it.'
    : 'Suggested from the words in your description.';

/**
 * Keeps the plan for the create wizard (this browser tab only).
 * @param {Storage} storage
 * @param {unknown} plan
 * @returns {boolean} whether it was saved
 */
export function savePlan(storage, plan) {
  const clean = normalizePlan(plan);
  if (!clean) return false;
  try {
    storage.setItem(PLAN_KEY, JSON.stringify(clean));
    return true;
  } catch {
    return false;
  }
}

/**
 * The saved plan, checked again, or null.
 * @param {Storage} storage
 */
export function loadPlan(storage) {
  try {
    return normalizePlan(JSON.parse(storage.getItem(PLAN_KEY) ?? 'null'));
  } catch {
    return null;
  }
}

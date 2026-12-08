import { isEmail } from './types.js';

const INDIAN_MOBILE = /^(?:\+91[\s-]?)?[6-9]\d{9}$/;
const PAN = /^[A-Z]{5}\d{4}[A-Z]$/;
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const AADHAAR = /^[2-9]\d{3}\s?\d{4}\s?\d{4}$/;
const PEOPLE_TABLE =
  /(customer|user|member|employee|staff|lead|contact|passenger|student|patient|person|people|client|guest)/;
const ALWAYS_PERSONAL_NAME =
  /^(full_name|first_name|last_name|contact_name|customer_name|person_name|passenger_name)$/;
const NAME_COLUMN = /(^|_)name$/;
const OTHER_PERSONAL = [
  { kind: 'address', pattern: /(address|street|pincode|pin_code|zip)/ },
  { kind: 'date_of_birth', pattern: /(dob|birth)/ },
  { kind: 'contact', pattern: /^contact$/ },
];

/**
 * Luhn checksum for card-like numbers.
 * @param {string} digits
 * @returns {boolean}
 */
export function luhnValid(digits) {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (double) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    double = !double;
  }
  return sum % 10 === 0;
}

const VALUE_DETECTORS = [
  { kind: 'email', label: 'email addresses', test: isEmail },
  {
    kind: 'phone',
    label: 'Indian mobile numbers',
    test: (v) => INDIAN_MOBILE.test(v.replace(/[\s()-]/g, '')),
  },
  { kind: 'pan', label: 'PAN numbers', test: (v) => PAN.test(v) },
  { kind: 'gstin', label: 'GSTIN numbers', test: (v) => GSTIN.test(v) },
  { kind: 'aadhaar', label: 'Aadhaar-like numbers', test: (v) => AADHAAR.test(v) },
  {
    kind: 'card',
    label: 'card numbers',
    test: (v) => {
      const digits = v.replace(/[\s-]/g, '');
      return /^\d{13,19}$/.test(digits) && luhnValid(digits);
    },
  },
];

/**
 * Detects personal data in one column, by values (≥ 60% match) or by name.
 * @param {string} datasetName
 * @param {string} column
 * @param {string[]} values non-empty raw values
 * @param {{ hasContactColumns: boolean }} context
 * @returns {{ kind: string, reason: string } | null}
 */
export function detectColumn(datasetName, column, values, { hasContactColumns }) {
  if (values.length > 0) {
    for (const detector of VALUE_DETECTORS) {
      const share = values.filter((v) => detector.test(String(v).trim())).length / values.length;
      if (share >= 0.6) {
        return {
          kind: detector.kind,
          reason: `${Math.round(share * 100)}% of values look like ${detector.label}`,
        };
      }
    }
  }
  const peopleTable = PEOPLE_TABLE.test(datasetName) || hasContactColumns;
  if (ALWAYS_PERSONAL_NAME.test(column) || (NAME_COLUMN.test(column) && peopleTable)) {
    return { kind: 'name', reason: `"${column}" holds people's names` };
  }
  for (const { kind, pattern } of OTHER_PERSONAL) {
    if (pattern.test(column)) {
      return { kind, reason: `"${column}" is named like ${kind.replace(/_/g, ' ')}` };
    }
  }
  return null;
}

/**
 * Detects personal-data columns in a dataset.
 * @param {string} datasetName
 * @param {{ columns: string[], rows: Record<string, string>[] }} table raw table
 * @returns {Record<string, { kind: string, reason: string }>}
 */
export function detectPersonalData(datasetName, table) {
  const nonEmpty = (column) =>
    table.rows.map((r) => String(r[column] ?? '').trim()).filter((v) => v !== '');
  const valueFlags = Object.fromEntries(
    table.columns.map((c) => [
      c,
      detectColumn(datasetName, c, nonEmpty(c), { hasContactColumns: false }),
    ]),
  );
  const hasContactColumns = Object.values(valueFlags).some(
    (flag) => flag && (flag.kind === 'email' || flag.kind === 'phone'),
  );
  const flags = {};
  for (const column of table.columns) {
    const flag = valueFlags[column] ?? detectColumn(datasetName, column, [], { hasContactColumns });
    if (flag) flags[column] = flag;
  }
  return flags;
}

/**
 * Masks a value according to its personal-data kind.
 * Email: `pr***@acme.in`; phone: `98******21`; anything else: first character + `***`.
 * @param {string} kind
 * @param {unknown} value
 * @returns {string | null}
 */
export function maskValue(kind, value) {
  if (value === null || value === undefined || value === '') return null;
  const text = String(value);
  if (kind === 'email' && text.includes('@')) {
    const [local, domain] = text.split('@');
    return `${local.slice(0, 2)}***@${domain}`;
  }
  if (kind === 'phone') {
    const compact = text.replace(/[\s()-]/g, '');
    return compact.length > 4 ? `${compact.slice(0, 2)}******${compact.slice(-2)}` : '***';
  }
  return `${text.slice(0, 1)}***`;
}

/**
 * Adds personal-data flags to a profile and masks the sample values of flagged columns.
 * @param {{ columns: object[] }} profile
 * @param {Record<string, { kind: string, reason: string }>} flags
 * @returns {object} new profile
 */
export function applyPersonalData(profile, flags) {
  return {
    ...profile,
    columns: profile.columns.map((c) => {
      const personal = flags[c.name] ?? null;
      if (!personal) return { ...c, personal: null };
      return {
        ...c,
        personal,
        sampleValues: c.sampleValues.map((v) => maskValue(personal.kind, v)),
        values: null,
      };
    }),
  };
}

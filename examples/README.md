# Examples: Butterleaf Bakery

A small, fully fictional bakery you can turn into an MCP server in a minute. Every name, phone
number and email address here is made up (`example.com` emails, made-up 10-digit numbers).
The files were generated with a fixed seed, so the numbers below are exact.

| File                   | What it holds                                                                                                                    |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `bakery_orders.csv`    | 160 orders, 2 Sep to 30 Nov 2026: `order_id`, `customer_id`, `order_date`, `item`, `quantity`, `amount` (₹), `status`, `channel` |
| `bakery_customers.csv` | 40 customers: `customer_id`, `customer_name`, `phone`, `email`, `area`, `segment`, `joined_on`, `staff_note`                     |
| `bakery_policy.md`     | Opening hours, delivery, celebration cakes, cancellations and refunds, allergens, bulk orders                                    |

## Try it

1. Open the workspace (`/app.html`) on the live app or on `npm start`. There is no sign-up step.
2. Type _"Bakery orders, customers and our refund policy. Staff should look up customers and
   orders."_ and attach the three files.
3. Press Enter. AgentCraft builds the server and shows its MCP link, tools and masking.
4. Connect it to ChatGPT, Gemini CLI, VS Code, and desktop/web AI apps with custom MCP connectors,
   then ask the questions below. You can also run every tool from the server card with **Test**.

## What AgentCraft finds

- **A link between the tables:** `orders.customer_id` → `customers.customer_id`, overlap 1.00
  (every order's customer exists).
- **Personal data, masked by default:** `customer_name` (name), `phone` (100 % look like Indian
  mobile numbers) and `email` (100 % look like emails) start as `restricted`.
- **Shapes:** `orders` is a transaction table (date + amount + link) with a status field, so it gets
  totals, status breakdowns and overdue checks; `customers` is an entity table.
- **12 tools**, each with a reason: `about_server`, `search_knowledge`, `get_document`,
  `customer_overview`, `inactive_customers`, `customer_segments`, `status_breakdown_orders`,
  `overdue_orders`, `search_orders`, `get_order`, `search_customers`, `aggregate_orders`.

## Example questions and expected answers

Answers below are what the tools return at **staff** level after the owner set
`customers.staff_note` to `hidden`. Masked values keep only enough to recognise a record.

**"Which customers do we have in Baner?"** → `search_customers` with `filters: { area: "Baner" }`

```json
{
  "summary": "4 customers record(s) match; showing 2.",
  "data": [
    {
      "customer_id": "C-006",
      "customer_name": "K***",
      "phone": "98******38",
      "email": "ka***@example.com",
      "area": "Baner",
      "segment": "retail",
      "joined_on": "2025-03-01"
    },
    {
      "customer_id": "C-009",
      "customer_name": "O***",
      "phone": "98******57",
      "email": "om***@example.com",
      "area": "Baner",
      "segment": "cafe",
      "joined_on": "2025-12-23"
    }
  ],
  "masked_fields": ["customer_name", "phone", "email"],
  "sources": [{ "dataset": "customers", "version": 1, "as_of": "2025-12-28" }]
}
```

`staff_note` is not in the answer at all: hidden fields are never returned or searchable.

**"How is customer C-011 doing?"** → `customer_overview` with `customer_id: "C-011"`

```json
{
  "summary": "C-011: 5 orders, total 2640, last on 2026-11-30 (0 days ago), segment Champions.",
  "data": [
    {
      "customer_id": "C-011",
      "customer_name": "A***",
      "phone": "98******03",
      "email": "aa***@example.com",
      "order_count": 5,
      "total_spend": 2640,
      "avg_order_value": 528,
      "first_order": "2026-09-02",
      "last_order": "2026-11-30",
      "segment": "Champions"
    }
  ]
}
```

**"What did we sell, by order status?"** (owner or editor) → `aggregate_orders` with
`metric: "sum", field: "amount", group_by: "status"`

```json
{
  "summary": "sum of amount over 160 orders row(s) by status: overall 87400.",
  "data": [
    { "status": "delivered", "value": 70330, "rows": 124 },
    { "status": "pending", "value": 10800, "rows": 24 },
    { "status": "refunded", "value": 3800, "rows": 7 },
    { "status": "cancelled", "value": 2470, "rows": 5 }
  ]
}
```

**"Delivered revenue per month?"** → `aggregate_orders` with `period: "month"` and
`filters: { status: "delivered" }`: Sep 2026 ₹21,320 · Oct ₹19,740 · Nov ₹29,270 (total ₹70,330).

**"Can a customer get a refund if they cancel a cake?"** → `search_knowledge`

> From _Bakery policy_, section "Cancellations and refunds": "Orders cancelled at least 24 hours
> before pickup get a full refund. Cancellations within 24 hours get a 50 percent refund, because
> baking has usually started."

**Change by asking** (owner, in the workspace): _"Never show customer phone numbers and add
baker@example.com as editor"_ → a proposal, applied only when the owner confirms:

```json
{
  "proposal": {
    "settings": { "fieldLevels": { "customers": { "phone": "hidden" } } },
    "members": [{ "email": "baker@example.com", "role": "editor" }]
  },
  "summary": ["Set \"customers.phone\" visibility to hidden.", "Add baker@example.com as editor."],
  "source": "rules"
}
```

With Gemini configured, `source` is `gemini`; the result is validated the same way.

## Checked by tests

`tests/integration/rubric-scenarios.test.js` loads these exact files and checks, over a real MCP
client session:

1. The foreign key, the personal-data flags, masking for staff, the hidden column, the policy
   passage and exact totals for the owner (computed independently from the CSV).
2. A plain-English change (hide phone, add editor, make orders editable) applied and reflected in
   MCP at once, then an editor's propose → confirm → undo of an order status, with the SHA-256
   audit chain still valid and no raw phone number or email anywhere in it.

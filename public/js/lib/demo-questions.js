// Questions visitors can ask the public demo servers from the landing page. Each one is a real
// call to a public tool; a test runs every one of them against the demo servers.

export const DEMO_QUESTIONS = Object.freeze({
  'demo-skyroute': [
    {
      label: 'How many flights are in each status?',
      tool: 'aggregate_flights',
      args: { metric: 'count', group_by: 'status' },
    },
    {
      label: 'Which flights are delayed the longest?',
      tool: 'search_flights',
      args: { filters: { status: 'Delayed' }, sort_by: 'delay_minutes', order: 'desc', limit: 5 },
    },
    {
      label: 'What is the checked baggage allowance?',
      tool: 'search_knowledge',
      args: { query: 'checked baggage allowance', limit: 2 },
    },
  ],
  'demo-exchange': [
    {
      label: 'Which symbols rose the most on the last trading day?',
      tool: 'top_movers',
      args: { direction: 'up' },
    },
    {
      label: 'Which symbols fell the most?',
      tool: 'top_movers',
      args: { direction: 'down' },
    },
    {
      label: 'How may I use this data?',
      tool: 'search_knowledge',
      args: { query: 'how may I use this data', limit: 2 },
    },
  ],
});

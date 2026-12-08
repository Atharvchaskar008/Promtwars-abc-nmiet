import { Router } from 'express';
import { z } from 'zod';
import { callableTool, listableTools, publicEndpointScope } from '../access/scopes.js';
import { createLimiter } from '../access/ratelimit.js';
import { APP } from '../config.js';
import { errors, parseOrThrow } from '../errors.js';
import { describeTool } from '../engine/designer.js';
import { fieldLevel } from '../engine/fields.js';
import { callAndAudit } from '../mcp/build-server.js';
import { mcpUrls } from '../store/blueprint.js';
import { todayIn } from '../time.js';

const RunSchema = z.object({ args: z.record(z.string(), z.unknown()).default({}) }).strict();
const PUBLIC_ACTOR = Object.freeze({ kind: 'public', label: 'website demo' });

const columnsWithoutSamples = (dataset) =>
  dataset.profile.columns.map((c) => {
    const level = fieldLevel(dataset, c);
    const open = level === 'public' || level === 'internal';
    return {
      name: c.name,
      type: c.type,
      level,
      personal: c.personal?.kind ?? null,
      values: open ? c.values : null,
    };
  });

/**
 * Showcase view of a demo server: data model, personal-data flags and every design decision
 * with its reason, but no row samples, and only the public tools in full.
 * @param {object} server
 * @param {string} baseUrl
 */
export function demoBlueprint(server, baseUrl) {
  return {
    id: server.id,
    name: server.name,
    purpose: server.purpose,
    goals: server.goals,
    mode: server.mode,
    mcp: { publicUrl: mcpUrls(server, baseUrl).publicUrl },
    datasets: [...server.datasets.values()].map((d) => ({
      name: d.name,
      audience: d.audience,
      editable: d.editable,
      rows: d.profile.rowCount,
      asOf: d.profile.asOf,
      shapes: d.shapes.map((s) => ({ shape: s.shape, reason: s.reason })),
      columns: columnsWithoutSamples(d),
    })),
    relations: server.relations,
    documents: server.documents.map((d) => ({ id: d.id, title: d.title, audience: d.audience })),
    publicTools: listableTools(server, 'public').map(describeTool),
    decisions: server.design.decisions.map(({ name, family, scope, status, reason }) => ({
      name,
      family,
      scope,
      status,
      reason,
    })),
    notes: server.design.notes,
    manifestHash: server.design.manifestHash,
  };
}

/**
 * Card for a public-mode server: what it offers anonymously and the terms of use.
 * @param {object} server
 * @param {{ baseUrl: string, limit: number }} options
 */
export function publicCard(server, { baseUrl, limit }) {
  return {
    id: server.id,
    name: server.name,
    purpose: server.purpose,
    publicUrl: mcpUrls(server, baseUrl).publicUrl,
    tools: listableTools(server, 'public').map(({ name, title, description }) => ({
      name,
      title,
      description,
    })),
    terms: [
      'Read-only: public tools cannot change data.',
      'Anonymous: no sign-in; only data marked public is available.',
      `Rate limited to ${limit} requests per minute per address.`,
      'Calls are recorded in the owner’s tamper-evident audit log.',
    ],
  };
}

/**
 * Demo servers for the website, the demo tool runner, and public-mode server cards.
 * @param {{ store: object, config: object, clock: { now(): number } }} deps
 * @returns {import('express').Router}
 */
export function demosRouter({ store, config, clock }) {
  const router = Router();
  const baseUrl = config.publicBaseUrl;
  const demo = (req) => {
    const server = store.get(req.params.id);
    if (!server?.system) throw errors.notFound('Demo not found');
    return server;
  };

  router.get('/api/demos', (_req, res) => {
    const demos = store
      .list()
      .filter((s) => s.system)
      .map((s) => ({
        id: s.id,
        name: s.name,
        purpose: s.purpose,
        mode: s.mode,
        publicUrl: mcpUrls(s, baseUrl).publicUrl,
        datasets: s.datasets.size,
        documents: s.documents.length,
        tools: s.design.tools.length,
        publicTools: listableTools(s, 'public').length,
      }));
    res.json({ demos });
  });

  router.get('/api/demos/:id', (req, res) => {
    res.json({ demo: demoBlueprint(demo(req), baseUrl) });
  });

  router.post(
    '/api/demos/:id/tools/:tool/run',
    createLimiter(config.rateLimits.demo),
    async (req, res) => {
      const server = demo(req);
      const scope = publicEndpointScope(server);
      const tool = scope ? callableTool(server, req.params.tool, scope) : null;
      if (!tool) throw errors.notFound(`No public tool named "${req.params.tool}" on this demo`);
      const { args } = parseOrThrow(RunSchema, req.body ?? {}, 'Send { "args": { … } }');
      const now = clock.now();
      const result = await callAndAudit({
        server,
        tool,
        args,
        scope,
        actor: PUBLIC_ACTOR,
        now,
        today: todayIn(now, APP.timeZone),
      });
      res.json({
        tool: tool.name,
        isError: Boolean(result.isError),
        result: result.structuredContent ?? null,
        text: result.content[0].text,
      });
    },
  );

  router.get('/api/public/:id', (req, res) => {
    const server = store.get(req.params.id);
    if (!server || !publicEndpointScope(server)) throw errors.notFound('No public server here');
    res.json({ server: publicCard(server, { baseUrl, limit: config.rateLimits.mcp.limit }) });
  });

  return router;
}

import { onDeliveryChange } from "@paperboy/db";
import type { FastifyReply, FastifyRequest } from "fastify";
import { deliverySiteOf } from "./security.js";

const TTL_MS = 60_000;
const MAX_ENTRIES = 1000;
const KEPT_HEADERS = ["cache-control", "etag", "vary", "x-total-count"];

interface Entry {
  at: number;
  conditional: boolean;
  status: number;
  headers: Record<string, string>;
  payload: unknown;
}

export function createDeliveryCache() {
  const entries = new Map<string, Entry>();
  const pending = new WeakMap<FastifyRequest, { key: string; generation: string; conditional?: boolean }>();
  let generation: string | null = null;
  let local = 0;
  const unsubscribe = onDeliveryChange(() => {
    local++;
    generation = null;
    entries.clear();
  });

  return {
    unsubscribe,
    serve(req: FastifyRequest, reply: FastifyReply, epoch: string): boolean {
      const now = `${epoch}:${local}`;
      if (now !== generation) {
        entries.clear();
        generation = now;
      }
      const key = `${deliverySiteOf(req)}\n${req.url}`;
      const hit = entries.get(key);
      if (hit && Date.now() - hit.at < TTL_MS) {
        reply.headers(hit.headers).code(hit.status);
        if (hit.conditional && req.headers["if-none-match"] === hit.headers.etag) void reply.code(304).send();
        else void reply.send(hit.payload);
        return true;
      }
      pending.set(req, { key, generation: now });
      return false;
    },
    // Why: A list's ETag is its highest cv, which misses a removed item, so lists must not answer 304.
    conditional(req: FastifyRequest): void {
      const p = pending.get(req);
      if (p) p.conditional = true;
    },
    store(req: FastifyRequest, reply: FastifyReply, payload: unknown): void {
      const p = pending.get(req);
      pending.delete(req);
      if (!p || p.generation !== generation || (reply.statusCode !== 200 && reply.statusCode !== 404)) return;
      if (entries.size >= MAX_ENTRIES) {
        const oldest = entries.keys().next();
        if (!oldest.done) entries.delete(oldest.value);
      }
      const headers: Record<string, string> = {};
      for (const h of KEPT_HEADERS) {
        const v = reply.getHeader(h);
        if (typeof v === "string") headers[h] = v;
      }
      entries.set(p.key, { at: Date.now(), conditional: p.conditional === true, status: reply.statusCode, headers, payload });
    },
  };
}

export type DeliveryCache = ReturnType<typeof createDeliveryCache>;

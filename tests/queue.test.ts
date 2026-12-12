import { test } from "node:test";
import assert from "node:assert/strict";
import { runItem } from "../lib/run-item.ts";

const item = { variant_id: 7, force: false, revision: 42 };

function deps(opts: { taken?: { owner: string; force: boolean } | null; render?: () => Promise<string> }) {
  const calls: Array<{ owner: string; consume: boolean }> = [];
  const seen: Array<{ force: boolean; owner: string }> = [];
  return {
    calls,
    seen,
    d: {
      take: async () => (opts.taken === undefined ? { owner: "o1", force: true } : opts.taken),
      render: async (_id: number, o: { force: boolean; owner: string }) => {
        seen.push(o);
        return opts.render ? opts.render() : "rendered";
      },
      finish: async (_i: unknown, owner: string, consume: boolean) => {
        calls.push({ owner, consume });
      },
    },
  };
}

test("a finished render consumes its revision and uses force from the locked queue row", async () => {
  const { calls, seen, d } = deps({});
  assert.equal(await runItem(item, d), "rendered");
  assert.deepEqual(calls, [{ owner: "o1", consume: true }]);
  assert.deepEqual(seen, [{ force: true, owner: "o1" }]); // not item.force (false), the stored flag
});

test("an error before a durable result keeps the revision queued and still releases the claim", async () => {
  const { calls, d } = deps({ render: async () => { throw new Error("shopify down"); } });
  await assert.rejects(runItem(item, d), /shopify down/);
  assert.deepEqual(calls, [{ owner: "o1", consume: false }]);
});

test("a revision that can't be taken is busy, and nothing is finished", async () => {
  const { calls, d } = deps({ taken: null });
  assert.equal(await runItem(item, d), "busy");
  assert.deepEqual(calls, []);
});

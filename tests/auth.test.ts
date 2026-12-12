import { test } from "node:test";
import assert from "node:assert/strict";
import { bearerMatches } from "../lib/bearer.ts";

test("bearer check accepts the secret (ignoring stray whitespace) and nothing else", () => {
  assert.equal(bearerMatches("Bearer s3cret", "s3cret"), true);
  assert.equal(bearerMatches("Bearer s3cret\n", "s3cret\n"), true);
  assert.equal(bearerMatches("Bearer s3cre", "s3cret"), false);
  assert.equal(bearerMatches("Bearer s3cret-and-more", "s3cret"), false);
  assert.equal(bearerMatches(null, "s3cret"), false);
  assert.equal(bearerMatches("s3cret", "s3cret"), false);
});

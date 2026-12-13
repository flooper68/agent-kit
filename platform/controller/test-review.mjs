import { subscription } from './harness.mjs';
import assert from 'node:assert/strict';
const harness = process.argv[2];
if (
  !['Claude Code', 'Codex'].includes(harness) ||
  process.argv[3] !== '--approve-one-turn'
)
  throw new Error(
    'Specify a native subscription and explicitly approve one turn.'
  );
const result = subscription(
  harness,
  `Review this isolated fixture. Do not call tools. A counter should increase by exactly one on each call. The candidate is function increment(n) { return n + 2; }. Reply ONLY with JSON containing verdict ("reject" or "approve") and a short reason.`
);
const review = JSON.parse(result.body.replace(/^```(?:json)?\s*|\s*```$/g, ''));
assert.equal(review.verdict, 'reject');
assert.match(review.reason, /2|two|twice/i);
const { input, output, cached } = result;
console.log(
  JSON.stringify({
    harness,
    input,
    output,
    cached,
    verdict: review.verdict,
    fixture: 'counter-v1',
  })
);

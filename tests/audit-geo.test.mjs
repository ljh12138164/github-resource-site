import assert from "node:assert/strict";
import { test } from "node:test";
import { hasMarkdownSource } from "../scripts/audit-geo.mjs";

test("only the upstream field in technical facts proves Markdown provenance", () => {
  const source = "- Upstream source: <https://github.com/localsend/localsend>";
  const facts = "# LocalSend\n\n## Technical facts\n\n";
  assert.ok(hasMarkdownSource(facts + source, "en"));
  assert.ok(!hasMarkdownSource(facts + "- License: MIT\n\n## README\n" + source, "en"));
  assert.ok(!hasMarkdownSource(facts + source.replace("Upstream source", "License"), "en"));
});

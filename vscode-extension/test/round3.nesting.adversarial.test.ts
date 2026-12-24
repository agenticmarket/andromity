// The deep-nesting guard of `readable`: what sets it off, and what a comment then loses or lets through.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readable } from "../src/integrations/pullRequest/reviewFindings.js";

const TAIL = "\n\n[//]: # (SECRET-DEF)\n\n<!-- SECRET-COMMENT -->\n\n```html\n<div>keep</div>\n```";

function wrong(cases: Record<string, string>): string[] {
  return Object.entries(cases).flatMap(([name, head]) => {
    const out = readable(head + TAIL);
    return [
      ...(out.includes("SECRET-DEF") ? [`${name}: hidden definition shown`] : []),
      ...(out.includes("SECRET-COMMENT") ? [`${name}: hidden comment shown`] : []),
      ...(out.includes("<div>keep</div>") ? [] : [`${name}: tag in code lost`]),
    ];
  });
}

const fill = (unit: string) => unit.repeat(Math.ceil(20_000 / unit.length)).slice(0, 20_000);
const took = (body: string) => {
  const start = process.hrtime.bigint();
  readable(body);
  return Number(process.hrtime.bigint() - start) / 1e6;
};

describe("what must not set the guard off", () => {
  it("guard: dividers at the top level, a table separator, a setext heading and long rules in code", () => {
    assert.deepEqual(wrong({
      dashes: "-".repeat(80), spacedDashes: "- ".repeat(40), stars: "*".repeat(80), spacedStars: "* ".repeat(40),
      underscores: "_".repeat(80), spacedUnderscores: "_ ".repeat(40), indented: "   " + "- ".repeat(30), asCode: "        " + "- ".repeat(30),
      quoted: "> " + "-".repeat(80), table: "| a | b |\n" + "|---".repeat(2) + "|\n| 1 | 2 |", wideTable: "| " + "--- | ".repeat(30),
      heading: "## Title\n" + "-".repeat(200), rulesInCode: "```\n" + "=".repeat(60) + "\n" + "-".repeat(60) + "\n```",
    }), []);
  });

  it("a spaced divider inside a quote or a list item", () => {
    assert.deepEqual(wrong({ quotedDashes: "> " + "- ".repeat(30), quotedStars: "> " + "* ".repeat(30), listStars: "- " + "* ".repeat(30) }), []);
  });

  it("long runs of > or of list markers that are only text in a code block", () => {
    assert.deepEqual(wrong({
      pytest: "```\n" + ">".repeat(30) + " PDB post_mortem " + ">".repeat(30) + "\n```",
      yaml: "```yaml\n" + "- ".repeat(26) + "x\n```",
    }), []);
  });
});

describe("when the guard is meant to fire", () => {
  it("one absurd line does not let hidden text elsewhere through or strip code", () => {
    assert.deepEqual(wrong({ quotes: "> ".repeat(30) + "x", lists: "- ".repeat(30) + "x", numbers: "1. ".repeat(30) + "x" }), []);
  });

  it("guard: 20,000 characters of absurd nesting on one line or on many finish in time", () => {
    for (const unit of ["> ", ">", "- - x ", "1. 1. ", "> - 1. * ", "> ".repeat(30) + "x\n", "- ".repeat(30) + "x\n", "> ".repeat(24) + "x\n", "- ".repeat(24) + "x\n", "1. ".repeat(24) + "x\n"]) {
      const ms = took(fill(unit));
      assert.ok(ms < 300, `${JSON.stringify(unit.slice(0, 12))} took ${ms.toFixed(0)} ms`);
    }
  });

  it("24 markers, one short of the guard, followed by plain lines finish in time", () => {
    const body = ("- ".repeat(24) + "x\n" + "y\n".repeat(10_000)).slice(0, 20_000);
    const ms = took(body);
    assert.ok(ms < 300, `took ${ms.toFixed(0)} ms on ${body.length} characters`);
  });
});

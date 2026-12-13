import { test } from "node:test";
import assert from "node:assert/strict";
import { blank, libraryPapers, recordVisit } from "../app/desk/data.ts";
import {
  duplicatePairs,
  mergePaper,
  restorePaper,
  trash,
} from "../app/desk/organize.ts";
test("recovering a local paper preserves progress, folder and star", () => {
  const p = { id: "one", title: "Local" };
  const state = recordVisit(
    recordVisit(
      { ...blank, added: [p], stars: ["one"], moved: { one: "personal" } },
      "one",
      7,
    ),
    "one",
    2,
  );
  const removed = trash(state, [p.id]);
  assert.deepEqual(libraryPapers(removed, []), []);
  assert.equal(removed.visits.one.high, 7);
  assert.deepEqual(restorePaper(removed, p.id), state);
});
test("merge prefers a readable local copy and keeps the alternative restorable", () => {
  const ref = {
    id: "r",
    title: "Brief",
    doi: "https://doi.org/10.1234/HELLO",
    availability: "reference",
    authors: "A",
  };
  const local = { id: "l", title: "Brief", doi: "10.1234/hello", authors: "" };
  const pairs = duplicatePairs([ref, local]);
  assert.equal(pairs.length, 1);
  const { keep, extra } = pairs[0];
  assert.equal(keep, local);
  const next = mergePaper({ ...blank, stars: [ref.id] }, keep, extra);
  const found = libraryPapers(next, [ref, local]);
  assert.equal(found.length, 1);
  assert.equal(found[0].authors, "A");
  assert.equal(local.authors, "");
  assert.equal(libraryPapers(restorePaper(next, "r"), [ref, local]).length, 2);
});

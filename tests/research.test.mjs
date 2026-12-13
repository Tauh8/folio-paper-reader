import { test } from "node:test";
import assert from "node:assert/strict";
import { scopeError, matchPapers } from "../app/desk/researchScope.ts";

const local = {
  id: "local",
  title: "Training Transformers",
  translatedTitle: "训练方法",
  authors: "Head et al.",
  folder: "Reading / Models",
  year: 2026,
  availability: "local",
};
const ref = {
  id: "ref",
  title: "One",
  availability: "reference",
  doi: "10.1122/MixedCase",
};

test("research and notes only use up to six local PDFs, comparisons need two", () => {
  const papers = Array.from({ length: 7 }, (_, i) => ({
    ...local,
    id: String(i),
  }));
  for (const kind of ["ask", "compare", "notes"]) {
    assert.ok(scopeError(kind, []));
    assert.ok(scopeError(kind, [...papers.slice(0, 2), ref]));
    assert.equal(scopeError(kind, papers.slice(0, 2)), "");
    assert.equal(scopeError(kind, papers.slice(0, 6)), "");
    assert.ok(scopeError(kind, papers));
  }
  assert.equal(scopeError("ask", [local]), "");
  assert.ok(scopeError("compare", [local]));
  assert.equal(scopeError("citations", [ref, ...papers]), "");
});

test("the picker searches the displayed and translated titles, authors, folders, year and DOI", () => {
  const all = [ref, local];
  for (const term of ["trainING", "训练", "HEAD", " models  ", "2026"]) {
    assert.deepEqual(matchPapers(all, term), [local]);
  }
  assert.deepEqual(matchPapers(all, "10.1122/mixedcase"), [ref]);
  assert.deepEqual(matchPapers(all, "   "), all);
  assert.deepEqual(matchPapers(all, "something missing"), []);
});

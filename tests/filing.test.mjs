import test from "node:test";
import assert from "node:assert/strict";
import { renamePaper } from "../app/desk/organize.ts";
import { blank, libraryPapers } from "../app/desk/data.ts";
import {
  applyFiling,
  buildMetadataDiffs,
  directories,
  foldersIn,
  normalizedPath,
  placement,
  rebindAll,
  recommendations,
  relocate,
  restructure,
  reverse,
  validName,
} from "../app/desk/filing.ts";

const paper = (id, folder) => ({ id, folder, title: "Test " + id });
const catalog = {
  folders: ["A / 子", "AB", "B"],
  papers: [
    paper("p", "A"),
    paper("q", "A / 子"),
    paper("r", "AB"),
    paper("s", ""),
  ],
};
const state = {
  ...blank,
  folders: catalog.folders,
  stars: ["q"],
  visits: { q: { page: 7, time: 20 } },
  metadata: { q: { title: "Revised" } },
};
const paths = (s, c = catalog) =>
  libraryPapers(s, c.papers).map((p) => p.folder);
const dirs = (s, c = catalog) =>
  directories(s, c.folders, libraryPapers(s, c.papers));
const run = (s, action) => applyFiling(s, catalog, action);
const move = (from, to) => restructure(from, to, dirs(state), catalog.papers);

test("Rename preserves provenance, metadata, visits and filing across reload and restore", () => {
  const q = catalog.papers[1];
  const before = {
    ...state,
    added: [q],
    moved: { q: "B" },
    metadata: { q: { authors: "Folio", year: 2026 } },
  };
  const raw = "   新标题 / Attention   ";
  const after = JSON.parse(
    JSON.stringify(renamePaper(before, q, q.title, raw)),
  );
  assert.deepEqual(after, {
    ...before,
    metadata: { q: { ...before.metadata.q, title: raw.trim() } },
  });
  const renamed = libraryPapers(after, catalog.papers).filter(
    (p) => p.id === q.id,
  );
  assert.deepEqual(renamed, [
    { ...q, folder: "B", authors: "Folio", year: 2026, title: raw.trim() },
  ]);
  assert.deepEqual(renamePaper(after, renamed[0], q.title, q.title), before);
  assert.equal(q.title, "Test q");
});

test("Rename rejects invisible titles, stale edits and papers trashed in another window", () => {
  const q = catalog.papers[1];
  for (const invalid of [" ", "\u200b\u200c", "bad\u0000name"]) {
    assert.throws(() => renamePaper(blank, q, q.title, invalid), /标题/);
  }
  assert.throws(
    () => renamePaper(state, q, q.title, "second edit"),
    /另一窗口/,
  );
  assert.throws(
    () => renamePaper({ ...blank, removed: [q.id] }, q, q.title, "edit"),
    /回收站/,
  );
  assert.equal(renamePaper(state, q, q.title, "Revised"), state);
  assert.deepEqual(
    renamePaper(state, { ...q, title: "Revised" }, q.title, q.title).metadata,
    {},
  );
});

test("Nested folders include implied ancestors. Moving a subtree preserves sibling prefixes, metadata and visits", () => {
  assert.deepEqual(foldersIn(["", "A / X / Y", "A", "A / X", "AB"]), [
    "A",
    "A / X",
    "A / X / Y",
    "AB",
  ]);
  const action = move("A", "B / A");
  const next = run(state, action);
  assert.deepEqual(paths(next), ["B / A", "B / A / 子", "AB", ""]);
  assert.deepEqual(
    dirs(next).sort(),
    ["B / A / 子", "B / A", "AB", "B"].sort(),
  );
  assert.deepEqual(next.visits, state.visits);
  assert.deepEqual(next.stars, state.stars);
  assert.equal(libraryPapers(next, catalog.papers)[1].title, "Revised");
  assert.deepEqual(paths(run(next, reverse(action))), paths(state));
  assert.deepEqual(state.moved, {});
});
test("Deleting a folder hides catalogue paths after a reload, including empty ones, and never trashes its papers", () => {
  const action = move("A", null);
  const next = JSON.parse(
    JSON.stringify(run({ ...state, removed: ["q"] }, action)),
  );
  assert.deepEqual(dirs(next).sort(), ["AB", "B"]);
  assert.deepEqual(next.removed, ["q"]);
  assert.deepEqual(paths({ ...next, removed: [] }), ["", "", "AB", ""]);
  assert.deepEqual(
    paths(run({ ...next, removed: [] }, reverse(action))),
    paths(state),
  );
  assert.deepEqual(paths(run(state, move("A / 子", null))), [
    "A",
    "A",
    "AB",
    "",
  ]);
  assert(!dirs(run(state, move("B", null))).includes("B"));
});
test("The same selection may include a paper already at the destination. Empty folder creation can be undone", () => {
  const action = placement(relocate(catalog.papers, "AB"), dirs(state));
  assert.equal(action.moves.length, 3);
  const next = run(state, action);
  assert.deepEqual(paths(next), Array(4).fill("AB"));
  assert.deepEqual(paths(run(next, reverse(action))), paths(state));
  const empty = placement([], dirs(state), ["B / empty"]);
  assert.deepEqual(
    dirs(run(run(state, empty), reverse(empty))).sort(),
    dirs(state).sort(),
  );
});
test("Folder moves reject name collisions, descendants and missing sources. Undo detects later imports or concurrent edits", () => {
  for (const [from, to] of [
    ["A", "A / more"],
    ["A", "A"],
    ["A", "B"],
    ["Gone", "X"],
  ])
    assert.throws(() => move(from, to));
  const action = move("A", "B / A"),
    next = run(state, action);
  const undo = reverse(action);
  for (const changed of [
    { ...next, added: [paper("new", "B / A / 子")] },
    { ...next, folders: [...next.folders, "B / A / new"] },
    { ...next, moved: { ...next.moved, q: "AB" } },
    { ...next, folders: [...next.folders, "A"] },
  ])
    assert.throws(() => run(changed, undo), /变化/);
  assert.throws(() =>
    run(state, { ...action, moves: [...action.moves, action.moves[0]] }),
  );
});
test("Local import duplicates retain their metadata while a subsequent external refile takes precedence", () => {
  const added = paper("p", "A");
  added.title = "Local";
  const next = run({ ...state, added: [added] }, move("A", "B / A"));
  const refreshed = [paper("p", "C"), ...catalog.papers.slice(1)];
  assert.equal(libraryPapers(next, refreshed)[0].folder, "C");
  assert.equal(libraryPapers(next, refreshed)[0].title, "Local");
  assert.equal(libraryPapers(next, refreshed).length, 4);
  assert.equal(paths({ ...state, moved: { p: "B" } })[0], "B");
});
test("Rebinding moves a nested roadmap and its snapshot without changing unrelated names", () => {
  const backup = {
    moved: { p: "A", other: "AB", q: null },
    addedFolders: ["A / 子", "AB"],
  };
  const maps = {
    "A / 子": { folder: "A / 子", reorganizationBackup: backup },
    AB: { folder: "AB" },
  };
  const next = rebindAll(maps, ["A", "B / A"]);
  assert.equal(next.AB, maps.AB);
  assert.deepEqual(next["B / A / 子"].reorganizationBackup, {
    moved: { p: "B / A", other: "AB", q: null },
    addedFolders: ["B / A / 子", "AB"],
  });
  assert.deepEqual(rebindAll(next, ["B / A", "A"]), maps);
});
test("Model output cannot escape a selected subtree, create a disallowed folder, or select an ambiguous row", () => {
  const item = (index, folder) => ({ index, folder, reason: "because" });
  const plan = (items, create = true) =>
    recommendations(catalog.papers, items, "A", dirs(state), create);
  const rows = plan([
    item(1, "A/新主题"),
    item(2, "AB"),
    item(3, "A / 子"),
    item(4, "A/../B"),
    item(9, "A"),
  ]);
  assert.deepEqual(
    rows.map((r) => r.destination),
    ["A / 新主题", "A / 子", "A / 子", ""],
  );
  assert.deepEqual(
    rows.map((r) => r.checked),
    [true, false, true, false],
  );
  assert.equal(rows[0].reason, "because");
  assert(!plan([item(1, "A/新主题")], false)[0].checked);
  assert(!plan([item(1, "A/新主题"), item(1, "A/其他")])[0].checked);
  for (const value of [
    "/root",
    "A//B",
    "../",
    "A/.",
    "A/constructor",
    "A/\u0000",
    "A/\\bad",
    "A/".repeat(12) + "B",
  ])
    assert.equal(normalizedPath(value), "");
  assert(!validName(" "));
});

test("AI filing can enrich paper metadata alongside or without folder moves and cleanly undo both", () => {
  const papers = [
    {
      ...paper("p", "A"),
      authors: "作者未注明",
      venue: "",
      year: 0,
    },
    {
      ...paper("q", "A / 子"),
      authors: "Existing Author",
      venue: "ICML",
      year: 2024,
    },
  ];
  const rows = recommendations(
    papers,
    [
      {
        index: 1,
        folder: "",
        reason: "从首页补全作者、会议与年份",
        metadata: {
          authors: "Jacob Devlin, Ming-Wei Chang",
          venue: "NAACL",
          year: 2019,
          translatedTitle: "BERT 双向预训练",
        },
      },
      {
        index: 2,
        folder: "B",
        reason: "归入主题并补全 DOI",
        metadata: {
          authors: "Existing Author",
          year: 1400,
          doi: "10.1234/example",
        },
      },
    ],
    "",
    dirs(state),
    true,
  );
  // Paper 1 stays in folder A, checked purely for metadata enrichment.
  assert.equal(rows[0].destination, "A");
  assert.equal(rows[0].checked, true);
  assert.deepEqual(rows[0].metadata, {
    authors: "Jacob Devlin, Ming-Wei Chang",
    venue: "NAACL",
    year: 2019,
    translatedTitle: "BERT 双向预训练",
  });
  // Paper 2 ignores identical authors & out-of-range year, keeps DOI + move.
  assert.equal(rows[1].destination, "B");
  assert.deepEqual(rows[1].metadata, { doi: "10.1234/example" });

  const diffs = buildMetadataDiffs(
    rows.map((r) => ({ id: r.paper.id, patch: r.metadata })),
    state.metadata,
  );
  const action = placement(
    [{ id: "q", from: "A / 子", to: "B" }],
    dirs(state),
    [],
    diffs,
  );
  const next = JSON.parse(JSON.stringify(run(state, action)));
  const view = libraryPapers(next, catalog.papers);
  assert.equal(view[0].authors, "Jacob Devlin, Ming-Wei Chang");
  assert.equal(view[0].venue, "NAACL");
  assert.equal(view[0].year, 2019);
  assert.equal(view[1].folder, "B");
  assert.equal(view[1].doi, "10.1234/example");
  assert.equal(view[1].title, "Revised");

  // Undo restores both folder location and prior metadata cleanly.
  const reverted = run(next, reverse(action));
  assert.deepEqual(reverted.metadata, state.metadata);
  assert.deepEqual(paths(reverted), paths(state));

  // Stale concurrent metadata edit is detected on undo.
  const tampered = {
    ...next,
    metadata: {
      ...next.metadata,
      p: { ...next.metadata.p, authors: "Manual" },
    },
  };
  assert.throws(() => run(tampered, reverse(action)), /变化/);
});

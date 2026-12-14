// Run with `npm run test:lib` (node's built-in runner; no bundler needed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, buildLegend, colorOf, parseFilter, resolveLinks, nodeRadius, labelEligible, fitTransform, graphBounds, placeLabels, labelText, nodeFill, legendLabel, showsIcon, landmarks, labelOrigin, edgeEnds } from "./graph.ts";
import type { GraphOptions } from "./graph.ts";
import type { NoteEntry } from "./commands";

const note = (path: string, title: string, tags: string[] = [], note_type: string | null = null): NoteEntry =>
  ({ path, title, tags, note_type, modified: 0, icon: null, parent: null });

const notes = [
  note("notes/hub.md", "Hub", ["project/alpha"]),
  note("notes/work/a.md", "Alpha", ["project/alpha", "work"]),
  note("notes/work/b.md", "Beta", ["work"], "meeting"),
  note("notes/c.md", "Gamma", ["idea"]),
  note("notes/lonely.md", "Lonely"),
];

// Raw rows as the indexer stores them: the target is the wiki-link text.
const raw: Array<[string, string]> = [
  ["notes/hub.md", "Alpha"],           // by title
  ["notes/hub.md", "b"],               // by stem
  ["notes/work/a.md", "notes/c.md"],   // by path
  ["notes/work/a.md", "alpha"],        // self-link, dropped
  ["notes/work/a.md", "Missing"],      // unresolved, dropped
  ["notes/hub.md", "ALPHA"],           // duplicate, collapsed
  ["notes/c.md", "hub"],
];

const opts = (o: Partial<GraphOptions> = {}): GraphOptions =>
  ({ mode: "global", centre: null, depth: 1, filter: "", showOrphans: true, ...o });

test("links resolve like vault::resolve and collapse duplicates", () => {
  assert.deepEqual(resolveLinks(notes, raw), [
    { source: "notes/hub.md", target: "notes/work/a.md", kind: "link" },
    { source: "notes/hub.md", target: "notes/work/b.md", kind: "link" },
    { source: "notes/work/a.md", target: "notes/c.md", kind: "link" },
    { source: "notes/c.md", target: "notes/hub.md", kind: "link" },
  ]);
});

test("a relation property is an edge too, and a written link outranks it", () => {
  const rows: Array<[string, string, string]> = [
    ["notes/work/a.md", "Gamma", "relation"],   // a relation only
    ["notes/hub.md", "Alpha", "relation"],      // also written as a link below
    ["notes/hub.md", "Alpha", "link"],
  ];
  assert.deepEqual(resolveLinks(notes, rows), [
    { source: "notes/work/a.md", target: "notes/c.md", kind: "relation" },
    { source: "notes/hub.md", target: "notes/work/a.md", kind: "link" },
  ]);
  // Relations off: only what someone wrote is drawn.
  const off = buildGraph(notes, rows, opts({ showRelations: false, showOrphans: false }));
  assert.deepEqual(off.links.map((l) => l.kind), ["link"]);
  const on = buildGraph(notes, rows, opts({ showOrphans: false }));
  assert.equal(on.links.length, 2);
});

test("global graph carries every note, degree counts both directions", () => {
  const g = buildGraph(notes, raw, opts());
  assert.equal(g.nodes.length, 5);
  assert.equal(g.links.length, 4);
  const deg = Object.fromEntries(g.nodes.map((n) => [n.title, n.degree]));
  assert.deepEqual(deg, { Hub: 3, Alpha: 2, Beta: 1, Gamma: 2, Lonely: 0 });
  assert.equal(g.nodes.find((n) => n.title === "Alpha")?.folder, "notes/work");
  assert.equal(g.nodes.every((n) => n.distance === undefined), true);
});

test("orphans toggle drops unlinked notes and counts them", () => {
  const g = buildGraph(notes, raw, opts({ showOrphans: false }));
  assert.deepEqual(g.nodes.map((n) => n.title), ["Gamma", "Hub", "Alpha", "Beta"]);
  assert.equal(g.hiddenOrphans, 1);
});

test("local graph walks depth hops from the centre in both directions", () => {
  const one = buildGraph(notes, raw, opts({ mode: "local", centre: "notes/work/b.md", depth: 1 }));
  assert.deepEqual(one.nodes.map((n) => [n.title, n.distance]), [["Hub", 1], ["Beta", 0]]);
  assert.equal(one.links.length, 1);

  const two = buildGraph(notes, raw, opts({ mode: "local", centre: "notes/work/b.md", depth: 2 }));
  assert.deepEqual(Object.fromEntries(two.nodes.map((n) => [n.title, n.distance])), { Hub: 1, Alpha: 2, Beta: 0, Gamma: 2 });

  // Depth is clamped to 1–3 and an unknown centre falls back to the global graph.
  assert.equal(buildGraph(notes, raw, opts({ mode: "local", centre: "notes/work/b.md", depth: 9 })).nodes.length, 4);
  assert.equal(buildGraph(notes, raw, opts({ mode: "local", centre: "nope.md" })).nodes.length, 5);
});

test("the centre survives the filter and the orphans toggle", () => {
  const g = buildGraph(notes, raw, opts({ mode: "local", centre: "notes/lonely.md", filter: "tag:work", showOrphans: false }));
  assert.deepEqual(g.nodes.map((n) => n.title), ["Lonely"]);
  assert.equal(g.hiddenOrphans, 0);
});

test("filter grammar: words, tag:, path:, type:, negation, quotes", () => {
  assert.deepEqual(parseFilter('al tag:#work -path:work/b "two words" type:Meeting -tag: TAGS:idea'), [
    { field: "title", value: "al", negated: false },
    { field: "tag", value: "#work", negated: false },
    { field: "path", value: "work/b", negated: true },
    { field: "title", value: "two words", negated: false },
    { field: "type", value: "meeting", negated: false },
    { field: "tag", value: "idea", negated: false },
  ]);
  const titles = (filter: string) => buildGraph(notes, raw, opts({ filter })).nodes.map((n) => n.title);
  assert.deepEqual(titles("a"), ["Gamma", "Alpha", "Beta"]);            // title substring, sorted by path
  assert.deepEqual(titles("tag:project"), ["Hub", "Alpha"]);            // parent tag matches children
  assert.deepEqual(titles("tag:work -type:meeting"), ["Alpha"]);
  assert.deepEqual(titles("path:work/"), ["Alpha", "Beta"]);
  assert.deepEqual(titles("-path:notes/work"), ["Gamma", "Hub", "Lonely"]);
  assert.deepEqual(titles('"lone"'), ["Lonely"]);
  // A filtered-out bridge is not walked through in local mode.
  const local = buildGraph(notes, raw, opts({ mode: "local", centre: "notes/work/b.md", depth: 3, filter: "-title:x -tag:project" }));
  assert.deepEqual(local.nodes.map((n) => n.title), ["Beta"]);
});

test("legend ranks keys by count; keys past the palette are gray", () => {
  const g = buildGraph(notes, raw, opts());
  const byTag = buildLegend(g.nodes, "tag");
  assert.deepEqual(byTag.map((e) => [e.key, e.count]), [["project/alpha", 2], ["idea", 1], ["work", 1]]);
  assert.equal(byTag[0].color, "blue");
  assert.equal(colorOf(g.nodes.find((n) => n.title === "Lonely")!, "tag", byTag), "gray");
  assert.equal(colorOf(g.nodes.find((n) => n.title === "Beta")!, "tag", byTag), byTag[2].color);

  const byFolder = buildLegend(g.nodes, "folder");
  assert.deepEqual(byFolder.map((e) => e.key), ["notes", "notes/work"]);
  assert.deepEqual(buildLegend(g.nodes, "none"), []);

  const many = Array.from({ length: 14 }, (_, i) => ({ id: `${i}`, title: "", icon: null, tags: [`t${i}`], folder: "", degree: 0 }));
  const legend = buildLegend(many, "tag");
  assert.equal(legend.length, 14);
  assert.equal(new Set(legend.slice(0, 8).map((e) => e.color)).size, 8, "the eight biggest keys, eight colours");
  assert.ok(legend.slice(8).every((e) => e.color === "gray"), "the rest are gray, not repeats");
  assert.ok(!legend.some((e) => (e.color as string) === "orange"), "the accent's hue marks the open note's links");
});

test("node radius grows with the square root of the link count, capped", () => {
  assert.equal(nodeRadius(0), 5);
  assert.equal(nodeRadius(4), 13);
  assert.equal(nodeRadius(400), 26);
});

test("names go to hubs at fit zoom, to every node when zoomed in", () => {
  const nodes = Array.from({ length: 300 }, (_, i) => ({ id: `n${i}`, degree: i < 10 ? 20 - i : i % 3 }));
  assert.equal(labelEligible(nodes.slice(0, 20), 1).size, 20, "a small graph names every node");
  const atRest = labelEligible(nodes, 1);
  assert.ok(atRest.size <= 40, "three hundred nodes cannot all be named");
  assert.ok(atRest.has("n0") && atRest.has("n9"), "the hubs are");
  assert.ok([...atRest].every((id) => nodes.find((n) => n.id === id)!.degree >= 2), "never a leaf");
  assert.ok(labelEligible(nodes, 3).size > atRest.size, "zooming in names more of them");
  assert.equal(labelEligible(nodes, 4).size, 300, "and at full zoom (the view's maximum), all of them");
  const withOpen = labelEligible(nodes, 1, new Set(["n299", "gone"]));
  assert.ok(withOpen.has("n299"), "the open note and its neighbours are always named");
  assert.ok(!withOpen.has("gone"), "but only if they are drawn");
});

test("templates stay out of the graph unless asked for", () => {
  const withTpl = [...notes, note("templates/daily.md", "{{date}}")];
  const rows: Array<[string, string]> = [...raw, ["templates/daily.md", "Hub"]];
  const off = buildGraph(withTpl, rows, opts());
  assert.equal(off.nodes.some((n) => n.id.startsWith("templates/")), false);
  assert.equal(off.total, 5);
  assert.equal(off.nodes.find((n) => n.title === "Hub")?.degree, 3, "a template's link is not counted");
  const on = buildGraph(withTpl, rows, opts({ showTemplates: true }));
  assert.equal(on.nodes.find((n) => n.id === "templates/daily.md")?.title, "Daily", "named for its file, not its placeholder");
  assert.equal(on.total, 6);
});

test("fitTransform centres the bounds and fits them inside the padding", () => {
  const t = fitTransform({ minX: 0, minY: 0, maxX: 200, maxY: 100 }, 440, 440, 20);
  assert.equal(t.scale, 1.6, "a small graph is capped, not blown up");
  assert.equal(t.x, -100 * 1.6);
  assert.equal(t.y, -50 * 1.6);
  const big = fitTransform({ minX: -1000, minY: -500, maxX: 1000, maxY: 500 }, 1040, 600, 20);
  assert.equal(big.scale, 0.5, "width-bound: (1040 - 40) / 2000");
  assert.equal(big.x, 0);
  // A legend in the bottom 100px: the graph fits above it and centres there.
  const inset = fitTransform({ minX: -100, minY: -100, maxX: 100, maxY: 100 }, 400, 500, { top: 0, right: 0, bottom: 100, left: 0 }, 0.2, 4);
  assert.equal(inset.scale, 2);
  assert.equal(inset.y, -50);
  assert.equal(inset.x, 0);
});

test("graphBounds covers circles and the label space under them", () => {
  assert.equal(graphBounds([]), null);
  assert.deepEqual(graphBounds([{ x: 0, y: 0, r: 5 }, { x: 10, y: -10, r: 5 }], 20), { minX: -5, minY: -15, maxX: 15, maxY: 25 });
});

test("placeLabels keeps the higher-priority label where two collide, and moves the other", () => {
  const cands = [
    { id: "a", x: 0, y: 0, r: 7, text: "Tour: Writing", priority: 1 },
    { id: "b", x: 40, y: 4, r: 7, text: "Second Brain", priority: 5 },
    { id: "c", x: 300, y: 0, r: 7, text: "Far away", priority: 0 },
  ];
  const shown = placeLabels(cands, 1);
  assert.equal(shown.get("b"), "below", "the hub keeps the reading position");
  assert.equal(shown.get("a"), "above", "the other label moves to a side with room");
  assert.equal(shown.get("c"), "below", "a label with room is always drawn below");
  assert.equal(placeLabels(cands, 8).get("a"), "below", "zoomed in, the boxes shrink apart");
  // An unnamed node still keeps labels off its circle.
  const blocked = placeLabels([
    { id: "hub", x: 0, y: 0, r: 7, text: "Hub", priority: 3 },
    { id: "leaf", x: 0, y: 16, r: 7, text: "Leaf", priority: 0, named: false },
  ], 1);
  assert.notEqual(blocked.get("hub"), "below", "the hub's label would land on the leaf");
});

test("placeLabels always names a forced label and keeps the rest off it", () => {
  const cands = [
    { id: "open", x: 0, y: 0, r: 7, text: "Welcome", priority: 0, force: true, named: false },
    { id: "hub", x: 10, y: 2, r: 20, text: "Tour: Agents and the CLI", priority: 99 },
    { id: "nb", x: 0, y: 6, r: 7, text: "Tour: Linking", priority: 50 },
  ];
  const shown = placeLabels(cands, 1);
  assert.ok(shown.has("open"), "the open note is named even where its label lands on a circle");
  assert.ok(!shown.has("nb"), "a neighbour whose label would cover it waits");
});

test("a forced label tries every side before landing on its cluster", () => {
  const open = { id: "open", x: 0, y: 0, r: 7, text: "Welcome", priority: 0, force: true };
  const below = { id: "below", x: 0, y: 22, r: 7, text: "", priority: 0, named: false };
  assert.equal(placeLabels([open, below], 1).get("open"), "above", "below is taken by a neighbour");
  // Boxed in on every side: the side over the fewest nodes.
  const ring = [[0, 22], [0, -22], [-40, -2], [-40, 2], [40, 0]].map(([x, y], i) => ({ id: `n${i}`, x, y, r: 7, text: "", priority: 0, named: false }));
  assert.equal(placeLabels([open, ...ring], 1).get("open"), "below");
  const ring2 = [[0, 22], [-8, 22], [0, -22], [-40, 0], [40, 0]].map(([x, y], i) => ({ id: `n${i}`, x, y, r: 7, text: "", priority: 0, named: false }));
  assert.notEqual(placeLabels([open, ...ring2], 1).get("open"), "below", "two nodes below, one elsewhere");
});

test("label boxes include the plate drawn behind the text", () => {
  // The text boxes clear by 8px (3px halo each), but the plates reach 5px past the text.
  const a = { id: "a", x: 0, y: 0, r: 4, text: "", w: 40, priority: 2 };
  const b = { id: "b", x: 54, y: 0, r: 4, text: "", w: 40, priority: 1 };
  assert.equal(placeLabels([a, b], 1, { char: 6.4, height: 14, gap: 3, plateX: 0, plateY: 0 }).get("b"), "below");
  assert.notEqual(placeLabels([a, b], 1).get("b"), "below");
});

test("a landmark is named over small nodes, never over another label", () => {
  // A hub ringed by leaves: no side of it is clear of their circles.
  const ring = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({
    id: `leaf${i}`, x: Math.cos(i * Math.PI / 4) * 24, y: Math.sin(i * Math.PI / 4) * 24, r: 5, text: "", priority: 0, named: false,
  }));
  const hub = { id: "hub", x: 0, y: 0, r: 12, text: "Projects", priority: 10 };
  assert.ok(!placeLabels([hub, ...ring], 1).has("hub"), "an ordinary label waits for room");
  assert.ok(placeLabels([{ ...hub, landmark: true }, ...ring], 1).has("hub"), "a landmark is drawn on its plate");
  const rival = { id: "rival", x: 0, y: 0, r: 12, text: "Projects", priority: 99, force: true };
  assert.equal(placeLabels([rival, { ...hub, x: 1, landmark: true }], 1).get("hub"), "above", "but never over a name");
});

test("a landmark buried in a dense cluster waits for a zoom", () => {
  // Two rings of specks: every side of the hub would hide several.
  const ring = Array.from({ length: 24 }, (_, i) => {
    const d = i < 12 ? 20 : 30;
    return { id: `leaf${i}`, x: Math.cos(i * Math.PI / 6) * d, y: Math.sin(i * Math.PI / 6) * d, r: 5, text: "", priority: 0, named: false };
  });
  const hub = { id: "hub", x: 0, y: 0, r: 12, text: "Projects", priority: 10, landmark: true };
  assert.ok(!placeLabels([hub, ...ring], 1).has("hub"));
});

test("a neighbour of the open note is named before a landmark it collides with", () => {
  const nb = { id: "nb", x: 0, y: 0, r: 6, text: "Neighbour", priority: 1001 };
  const hub = { id: "hub", x: 4, y: 0, r: 6, text: "Big hub", priority: 40, landmark: true };
  const out = placeLabels([hub, nb], 1);
  assert.equal(out.get("nb"), "below");
  assert.notEqual(out.get("hub"), "below");
});

test("landmarks are the best-connected nodes", () => {
  const nodes = Array.from({ length: 30 }, (_, i) => ({ id: `n${i}`, degree: i % 7 }));
  const top = landmarks(nodes, 5);
  assert.equal(top.size, 5);
  assert.ok([...top].every((id) => nodes.find((n) => n.id === id)!.degree === 6 || nodes.find((n) => n.id === id)!.degree === 5));
  assert.equal(landmarks([{ id: "a", degree: 1 }]).size, 0, "a leaf is no landmark");
});

test("placeLabels uses a measured width when given", () => {
  const near = [
    { id: "a", x: 0, y: 0, r: 5, text: "ab", priority: 2, w: 200 },
    { id: "b", x: 90, y: 0, r: 5, text: "cd", priority: 1 },
  ];
  assert.notEqual(placeLabels(near, 1).get("b"), "below", "a wide measured label claims its whole width");
  assert.equal(placeLabels(near.map((c) => ({ ...c, w: undefined })), 1).get("b"), "below", "estimated, two short names fit");
});

test("a label's box sits on the side it was placed", () => {
  assert.deepEqual(labelOrigin("below", 0, 0, 10, 40, 14, 3), { x: -20, y: 13 });
  assert.deepEqual(labelOrigin("above", 0, 0, 10, 40, 14, 3), { x: -20, y: -27 });
  assert.deepEqual(labelOrigin("right", 0, 0, 10, 40, 14, 3), { x: 13, y: -7 });
  assert.deepEqual(labelOrigin("left", 0, 0, 10, 40, 14, 3), { x: -53, y: -7 });
});

test("node colours fill from the chart series; legend keys read short", () => {
  assert.equal(nodeFill("blue"), "var(--chart-1)");
  assert.equal(nodeFill("gray"), "var(--text-tertiary)");
  assert.equal(legendLabel("collections/food-log", "folder"), "food-log");
  assert.equal(legendLabel("", "folder"), "");
  assert.equal(legendLabel("tour", "tag"), "#tour");
});

test("an emoji is drawn only once its node is big enough on screen", () => {
  assert.ok(!showsIcon(5, 1));
  assert.ok(showsIcon(5, 2));
  assert.ok(showsIcon(13, 0.8));
});

test("labelText clips long titles", () => {
  assert.equal(labelText("Short"), "Short");
  assert.equal(labelText("A".repeat(40), 10), "AAAAAAAAA…");
});

test("an edge runs rim to rim", () => {
  const e = edgeEnds(0, 0, 5, 100, 0, 10);
  assert.deepEqual(e, { x1: 5, y1: 0, x2: 90, y2: 0 });
  const touching = edgeEnds(0, 0, 10, 15, 0, 10);
  assert.equal(touching.x1, touching.x2, "overlapping circles draw no line");
});

test("a label tries the corners before giving up", () => {
  // Leaves straight below, above and to each side: only the corners are clear.
  const block = [[-8, 30], [0, -30], [40, 0], [-40, 0]].map(([x, y], i) => ({ id: `b${i}`, x, y, r: 5, text: "", priority: 0, named: false }));
  const n = { id: "n", x: 0, y: 0, r: 6, text: "Hi", w: 14, priority: 1 };
  assert.equal(placeLabels([n, ...block], 1).get("n"), "belowRight");
});

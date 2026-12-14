import { CSSProperties, useEffect, useMemo, useRef, useState, useCallback } from "react";
import {
  forceSimulation, forceLink, forceManyBody, forceCenter, forceCollide, forceX, forceY,
  Simulation, SimulationNodeDatum, SimulationLinkDatum, ForceLink, ForceX, ForceY,
} from "d3-force";
import { NoteEntry, commands } from "../../lib/commands";
import { Point, clamp, distance, midpoint, pinchFactor, wheelZoomFactor } from "../../lib/gestures";
import {
  buildGraph, buildLegend, colorOf, nodeRadius, clampDepth, MIN_DEPTH, MAX_DEPTH,
  GraphNode, GraphMode, ColorBy, labelEligible, graphBounds, fitTransform, placeLabels, labelText, LABEL_PX,
  nodeFill, legendLabel, showsIcon, ViewTransform, LabelSide, labelOrigin, landmarks, LOCAL_MAX_RADIUS, edgeEnds,
} from "../../lib/graph";
import { shortcutFor } from "../../lib/keymap";
import { CloseIcon, SearchIcon } from "./icons";
import styles from "./GraphView.module.css";

// The graph is a lens over the links table: `lib/graph.ts` decides what to
// show (mode, depth, filter, orphans, colours) and this component only lays it
// out. Positions live in the simulation, never in a note. The simulation runs
// live — d3 cools it down and stops once it settles; a drag, a changed node
// set or the play button warm it up again.

interface SimNode extends GraphNode, SimulationNodeDatum {}
type SimLink = SimulationLinkDatum<SimNode>;

interface Props {
  notes: NoteEntry[];
  /** The open note — the centre of the local graph (null: nothing open). */
  currentPath: string | null;
  /** Open straight into this mode; otherwise the mode from last time. */
  initialMode?: GraphMode;
  onNavigate: (path: string) => void;
  onClose: () => void;
}

/** Settings survive closing and reopening the graph within a session; they
 *  are view state, so they are not written anywhere. */
const remembered = { mode: "global" as GraphMode, depth: 1, filter: "", colorBy: "folder" as ColorBy, showOrphans: true, showRelations: true, showTemplates: false };

const LEGEND_MAX = 8;
const DRAG_THRESHOLD = 4;
const MIN_SCALE = 0.2;
const MAX_SCALE = 4;
/** One press of a zoom button. */
const ZOOM_STEP = 1.3;
/** How long the first layout may run before the graph is shown fitted:
 *  enough for the shape to form, short enough not to feel like a wait. */
const WARMUP_MS = 120;
/** A graph this small has room for every name, so nodes keep their labels'
 *  width apart rather than just their circles'. */
const ROOMY_GRAPH = 60;
/** How much of a title a label shows: a roomy graph has space for more of
 *  each name than a crowded one. */
const ROOMY_LABEL = 44;
const labelMax = (nodeCount: number) => (nodeCount <= ROOMY_GRAPH ? ROOMY_LABEL : 28);
/** The smallest a node is drawn on screen, in pixels, however far the view
 *  is zoomed out: below this a node is a speck, not something to point at. */
const MIN_NODE_PX = 3.5;
/** A gentle pull toward the middle for a big graph, so notes with no links
 *  don't drift out to a ring that shrinks everything else to fit it. */
const GRAVITY = 0.05;
/** How often a moving layout re-places its labels. */
const PLACE_EVERY_MS = 400;

const COLOR_OPTIONS: Array<{ value: ColorBy; label: string }> = [
  { value: "none", label: "None" },
  { value: "folder", label: "Folder" },
  { value: "tag", label: "Tag" },
];

/** Space a node keeps around it: its circle, or half its label in a roomy graph. */
function collideRadius(n: GraphNode, roomy: boolean, maxR: number): number {
  const r = nodeRadius(n.degree, maxR) + 8;
  return roomy ? Math.max(r, Math.min(130, (labelText(n.title, ROOMY_LABEL).length * LABEL_PX.char) / 2 + 6)) : r;
}

/** A node's drawn radius at this zoom: its size by links (capped at `maxR`,
 *  and on screen at `screenMax`), but never smaller on screen than
 *  MIN_NODE_PX — or, for the open note, CENTRE_MIN_PX, so it holds its own
 *  beside a big hub whatever its degree. */
function drawnRadius(degree: number, scale: number, maxR: number, centre = false, screenMax = Infinity): number {
  return Math.max(Math.min(nodeRadius(degree, maxR), screenMax / scale), (centre ? CENTRE_MIN_PX : MIN_NODE_PX) / scale);
}
/** A local graph fitted to the canvas is zoomed in: its discs are capped on
 *  screen, so a dozen points with names don't become balloons beside them. */
const LOCAL_SCREEN_MAX_PX = 12;
const CENTRE_MIN_PX = 7;
/** The open note's halo: how far it reaches past the disc, on screen. */
const HALO_PX = 7;
/** The largest node radius: a local graph's few nodes stay modest. */
const DEFAULT_MAX_RADIUS = 26;

/** Label metrics on screen: 12px names in a crowded graph; a roomy one
 *  (a local graph, a filtered one) has space for 13px names that hold their
 *  own beside the discs. */
const LABEL_METRICS = {
  dense: { font: 12, px: LABEL_PX },
  roomy: { font: 13, px: { ...LABEL_PX, char: 6.9, height: 15 } },
};
const labelMetrics = (nodeCount: number) => (nodeCount <= ROOMY_GRAPH ? LABEL_METRICS.roomy : LABEL_METRICS.dense);
/** The halo round a name, in the canvas colour: edges pass under the glyphs
 *  without a plate hiding the small nodes around them. */
const LABEL_HALO_PX = 3;

/** A label's width on screen, measured in the UI face at the label's size
 *  and its weight (the open note's name is bold, and wider), so collision
 *  boxes fit the real glyphs (an estimate runs long on narrow names and
 *  short on wide ones). Cached: titles repeat every placement. */
const widths = new Map<string, number>();
let measureCtx: CanvasRenderingContext2D | null | undefined;
let measureFace = "sans-serif";
function labelWidth(text: string, bold: boolean, fontPx: number): number | undefined {
  const key = `${bold ? "b" : "r"}${fontPx}${text}`;
  const known = widths.get(key);
  if (known !== undefined) return known;
  if (measureCtx === undefined) {
    measureCtx = document.createElement("canvas").getContext("2d");
    measureFace = getComputedStyle(document.documentElement).getPropertyValue("--font-sans").trim() || "sans-serif";
  }
  if (!measureCtx) return undefined;
  measureCtx.font = `${bold ? 600 : 500} ${fontPx}px ${measureFace}`;
  const w = measureCtx.measureText(text).width;
  widths.set(key, w);
  return w;
}

function ZoomInIcon() {
  return <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden><path d="M8 3.5v9M3.5 8h9" /></svg>;
}
function ZoomOutIcon() {
  return <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden><path d="M3.5 8h9" /></svg>;
}
function FitIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M2.5 6V3.5a1 1 0 0 1 1-1H6M10 2.5h2.5a1 1 0 0 1 1 1V6M13.5 10v2.5a1 1 0 0 1-1 1H10M6 13.5H3.5a1 1 0 0 1-1-1V10" />
    </svg>
  );
}

export function GraphView({ notes, currentPath, initialMode, onNavigate, onClose }: Props) {
  const [rawLinks, setRawLinks] = useState<Array<[string, string, string]> | null>(null);
  const [failed, setFailed] = useState(false);

  const [mode, setMode] = useState<GraphMode>(initialMode ?? remembered.mode);
  const [depth, setDepth] = useState(remembered.depth);
  const [filter, setFilter] = useState(remembered.filter);
  const [colorBy, setColorBy] = useState<ColorBy>(remembered.colorBy);
  const [showOrphans, setShowOrphans] = useState(remembered.showOrphans);
  const [showRelations, setShowRelations] = useState(remembered.showRelations);
  const [showTemplates, setShowTemplates] = useState(remembered.showTemplates);
  useEffect(() => {
    Object.assign(remembered, { mode, depth, filter, colorBy, showOrphans, showRelations, showTemplates });
  }, [mode, depth, filter, colorBy, showOrphans, showRelations, showTemplates]);

  // Local mode needs a centre; without an open note the toggle is disabled.
  const localMode = mode === "local" && currentPath !== null;
  const maxR = localMode ? LOCAL_MAX_RADIUS : DEFAULT_MAX_RADIUS;
  const maxRRef = useRef(maxR);
  maxRRef.current = maxR;
  const screenMax = localMode ? LOCAL_SCREEN_MAX_PX : Infinity;
  const screenMaxRef = useRef(screenMax);
  screenMaxRef.current = screenMax;

  useEffect(() => {
    commands.getLinkGraph().then(setRawLinks).catch(() => setFailed(true));
  }, [notes]);

  const model = useMemo(
    () => buildGraph(notes, rawLinks ?? [], { mode: localMode ? "local" : "global", centre: currentPath, depth, filter, showOrphans, showRelations, showTemplates }),
    [notes, rawLinks, localMode, currentPath, depth, filter, showOrphans, showRelations, showTemplates],
  );
  const legend = useMemo(() => buildLegend(model.nodes, colorBy), [model.nodes, colorBy]);
  // The legend lists the biggest keys; the rest open on request.
  const [legendOpen, setLegendOpen] = useState(false);
  const centre = localMode ? currentPath : null;
  // The open note is the one you are looking from, in either mode: it is
  // always named, its neighbours are named first when there is room, and the
  // edges between them are drawn stronger.
  const focus = currentPath && model.nodes.some((n) => n.id === currentPath) ? currentPath : null;
  const near = useMemo(() => {
    const out = new Set<string>();
    if (!focus) return out;
    out.add(focus);
    for (const l of model.links) {
      if (l.source === focus) out.add(l.target);
      if (l.target === focus) out.add(l.source);
    }
    return out;
  }, [focus, model.links]);
  const nearRef = useRef(near);
  nearRef.current = near;

  // Pointers down on the background, by id: one pans, two pinch (scale about
  // the fingers' midpoint). `gesture` is where the transform stood and where
  // the pointers were when the current gesture started; it is re-anchored
  // whenever a pointer joins or leaves so a finger can lift mid-pinch.
  const pointersRef = useRef(new Map<number, Point>());
  const gestureRef = useRef<{ x: number; y: number; tx: number; ty: number; dist: number; scale: number } | null>(null);
  // An in-progress drag of one node, by pointer id.
  const dragRef = useRef<{ pointerId: number; id: string; x: number; y: number; moved: boolean } | null>(null);

  // ── Simulation ──────────────────────────────────────────────────────────────
  const simRef = useRef<Simulation<SimNode, SimLink> | null>(null);
  const nodesRef = useRef<SimNode[]>([]);
  const linksRef = useRef<SimLink[]>([]);
  const signatureRef = useRef("");
  const [running, setRunning] = useState(false);
  // The drawn elements, by node id and by edge index. A tick moves these
  // directly: React lays the graph out once per model change, and the sixty
  // frames a second in between are two attribute writes each, not a re-render
  // of every node, circle, label and line.
  const nodeEls = useRef(new Map<string, SVGGElement | null>());
  const labelEls = useRef(new Map<string, SVGGElement | null>());
  const edgeEls = useRef<Array<SVGLineElement | null>>([]);
  const lastPaint = useRef(0);
  const lastPlace = useRef(0);
  const placeRef = useRef<() => void>(() => {});
  /** Called when the layout settles: refit (until the view is touched) and
   *  re-place labels. A ref, so the simulation built once calls the latest. */
  const onSettledRef = useRef<() => void>(() => {});
  /** Fit the view to the graph whenever it settles, until a pan, zoom or
   *  button says the person has chosen their own view. */
  const autoFitRef = useRef(true);
  const scopeRef = useRef<string | null>(null);
  /** Where a node's edges stop: its disc's rim at this zoom, or past the
   *  open note's halo. */
  const rimRef = useRef((n: SimNode, scale: number): number => {
    const open = n.id === centreRef.current || (!centreRef.current && n.id === focusRef.current);
    return drawnRadius(n.degree, scale, maxRRef.current, open, screenMaxRef.current) + (open ? HALO_PX / scale : 0);
  });
  /** Move every drawn element to where the simulation has it. */
  const paint = useCallback(() => {
    for (const n of nodesRef.current) {
      const at = `translate(${n.x ?? 0},${n.y ?? 0})`;
      nodeEls.current.get(n.id)?.setAttribute("transform", at);
      labelEls.current.get(n.id)?.setAttribute("transform", at);
    }
    const scale = transformRef.current.scale;
    const rim = rimRef.current;
    linksRef.current.forEach((l, i) => {
      const el = edgeEls.current[i];
      const s = l.source as SimNode, t = l.target as SimNode;
      if (!el || typeof s !== "object" || typeof t !== "object") return;
      const e = edgeEnds(s.x ?? 0, s.y ?? 0, rim(s, scale), t.x ?? 0, t.y ?? 0, rim(t, scale));
      el.setAttribute("x1", String(e.x1));
      el.setAttribute("y1", String(e.y1));
      el.setAttribute("x2", String(e.x2));
      el.setAttribute("y2", String(e.y2));
    });
  }, []);

  const sim = useCallback((): Simulation<SimNode, SimLink> => {
    if (!simRef.current) {
      simRef.current = forceSimulation<SimNode>([])
        .force("link", forceLink<SimNode, SimLink>([]).id((d) => d.id).distance(90).strength(0.6))
        // Repulsion past a few hundred units barely moves a node and costs the
        // most: capped, with a coarser approximation of far-away clusters.
        .force("charge", forceManyBody<SimNode>().strength(-200).distanceMax(600).theta(0.9))
        .force("center", forceCenter(0, 0))
        .force("x", forceX<SimNode>(0).strength(0))
        .force("y", forceY<SimNode>(0).strength(0))
        .force("collide", forceCollide<SimNode>((d) => nodeRadius(d.degree) + 8))
        // Settle in about a hundred frames rather than three hundred: the last
        // two hundred move nothing anyone can see, and the fans hear all of them.
        .alphaDecay(0.05)
        .alphaMin(0.02)
        // Thirty frames a second is as much as a settling graph shows; the
        // other thirty are eight hundred elements repainted for nothing.
        .on("tick", () => {
          const now = performance.now();
          if (now - lastPaint.current < 32) return;
          lastPaint.current = now;
          paint();
          // Labels follow a moving layout a few times a second, so names
          // never pile up while it settles.
          if (now - lastPlace.current > PLACE_EVERY_MS) { lastPlace.current = now; placeRef.current(); }
        })
        .on("end", () => { paint(); setRunning(false); onSettledRef.current(); })
        .stop();
    }
    return simRef.current;
  }, [paint]);
  useEffect(() => () => { simRef.current?.stop(); }, []);

  // A hidden window has nothing to lay out: d3 would otherwise keep ticking
  // behind another workspace.
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) { simRef.current?.stop(); setRunning(false); }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const heat = useCallback((alpha: number) => { sim().alpha(alpha).restart(); setRunning(true); }, [sim]);

  // Reconcile the simulation with the model: nodes that stay keep their
  // positions, new ones start near the centre, and the pinned centre sits at
  // the origin. Only a changed node/edge set warms the simulation back up.
  useEffect(() => {
    if (!rawLinks) return;
    const signature = `${centre ?? ""}|${model.nodes.map((n) => n.id).join("\n")}|${model.links.map((l) => `${l.source}>${l.target}`).join("\n")}`;
    if (signature === signatureRef.current) return;
    signatureRef.current = signature;
    // A new scope (global ↔ local, another centre, another depth) is a new
    // picture: fit it again, whatever was zoomed before.
    const scope = `${centre ?? ""}|${depth}`;
    if (scope !== scopeRef.current) { scopeRef.current = scope; autoFitRef.current = true; }

    const prev = new Map(nodesRef.current.map((n) => [n.id, n]));
    const spread = Math.min(400, 60 + model.nodes.length * 4);
    nodesRef.current = model.nodes.map((n) => {
      const kept = prev.get(n.id);
      const node: SimNode = kept ? Object.assign(kept, n) : { ...n, x: (Math.random() - 0.5) * spread, y: (Math.random() - 0.5) * spread };
      if (n.id === centre) { node.fx = 0; node.fy = 0; }
      else if (dragRef.current?.id !== n.id) { node.fx = null; node.fy = null; }
      return node;
    });
    linksRef.current = model.links.map((l) => ({ source: l.source, target: l.target, kind: l.kind }));
    edgeEls.current = [];
    const s = sim();
    // A small graph (a local one, a filtered one) spreads out enough that
    // every name fits beside its node; a big one packs by circles.
    const roomy = model.nodes.length <= ROOMY_GRAPH;
    s.force("collide", forceCollide<SimNode>((d) => collideRadius(d, roomy, maxRRef.current)));
    (s.force("x") as ForceX<SimNode>).strength(roomy ? 0 : GRAVITY);
    (s.force("y") as ForceY<SimNode>).strength(roomy ? 0 : GRAVITY);
    s.nodes(nodesRef.current);
    (s.force("link") as ForceLink<SimNode, SimLink>).links(linksRef.current).distance(roomy ? 130 : 90);
    // A fresh layout (first open, a new scope) runs its first steps before it
    // is shown, so it opens with its shape formed and fitted to the canvas
    // rather than as a burst from the centre that spills off the edges.
    const fresh = model.nodes.filter((n) => prev.has(n.id)).length < model.nodes.length / 2;
    if (fresh && autoFitRef.current) {
      s.alpha(1);
      const until = performance.now() + WARMUP_MS;
      while (performance.now() < until && s.alpha() > 0.1) s.tick();
      const fitted = fitNow(false);
      placeNow(fitted?.scale);
      heat(s.alpha());
    } else {
      heat(prev.size ? 0.6 : 1);
    }
    // fitNow and placeNow (declared below) are stable: no dependency.
  }, [model, centre, depth, rawLinks, sim, heat]);

  // After React has drawn a changed model, put every element where the
  // simulation already has it (a paused graph draws in place, not at 0,0).
  useEffect(() => { paint(); });

  const togglePlay = useCallback(() => {
    if (running) { sim().stop(); setRunning(false); } else heat(0.5);
  }, [running, sim, heat]);

  // ── Pan / zoom / drag (pointer events, so mouse, pen and touch share one path;
  // `touch-action: none` on the svg keeps the browser from scrolling or zooming
  // the page with the same fingers) ──
  const [transform, setTransform] = useState({ x: 0, y: 0, scale: 1 });
  // A fit glides into place; a pan or a pinch follows the fingers exactly.
  const [gliding, setGliding] = useState(false);
  const transformRef = useRef(transform);
  transformRef.current = transform;
  const svgRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ width: 900, height: 600 });
  const sizeRef = useRef(size);
  sizeRef.current = size;

  const legendRef = useRef<HTMLDivElement>(null);
  /** Show the whole graph, with a margin, in the canvas as it is now — above
   *  the legend, so no node sits under it. */
  const fitNow = useCallback((glide: boolean): ViewTransform | null => {
    const svg = svgRef.current;
    const bounds = graphBounds(nodesRef.current.map((n) => ({ x: n.x, y: n.y, r: nodeRadius(n.degree, maxRRef.current) })));
    if (!svg || !bounds) return null;
    const width = svg.clientWidth || sizeRef.current.width;
    const height = svg.clientHeight || sizeRef.current.height;
    const pad = Math.min(56, Math.max(20, Math.min(width, height) * 0.06));
    const legendH = legendRef.current ? legendRef.current.offsetHeight + 12 : 0;
    const t = fitTransform(bounds, width, height, { top: pad, right: pad, left: pad, bottom: Math.max(pad, legendH + 8) }, MIN_SCALE, 1.6);
    setGliding(glide);
    setTransform(t);
    return t;
  }, []);
  useEffect(() => {
    if (!gliding) return;
    const t = setTimeout(() => setGliding(false), 260);
    return () => clearTimeout(t);
  }, [gliding, transform]);

  /** The person has taken the view: stop refitting it under them. */
  const takeView = useCallback(() => { autoFitRef.current = false; setGliding(false); }, []);

  // ── Labels ──────────────────────────────────────────────────────────────────
  // Which nodes are named is decided as the layout moves (a few times a
  // second), when it settles, and whenever the zoom or the open note changes
  // — not every frame. The open note is always named; then its neighbours,
  // best-connected first, then the hubs this zoom has room for (leaves are
  // named only zoomed in). Every one of those passes the collision check:
  // a label whose box would land on a name or a node already there waits for
  // a zoom or the pointer. The dozen best-connected notes are landmarks:
  // named at any zoom, on whichever side of their node has room, even over
  // a small node's circle — so a fitted graph of hundreds still says what
  // each region is. Until the first placement, nothing but the open note
  // is named.
  const [placed, setPlaced] = useState<Map<string, LabelSide> | null>(null);
  const placeNow = useCallback((scaleNow?: number) => {
    const scale = scaleNow ?? transformRef.current.scale;
    const nodes = nodesRef.current;
    const near = nearRef.current;
    const eligible = labelEligible(nodes, scale, near);
    const hubs = landmarks(nodes);
    const max = labelMax(nodes.length);
    const metrics = labelMetrics(nodes.length);
    setPlaced(placeLabels(nodes.map((n) => {
      const text = labelText(n.title, max);
      const open = n.id === centreRef.current || n.id === focusRef.current;
      return {
        // The open note's plate keeps clear of its halo too.
        id: n.id, x: n.x ?? 0, y: n.y ?? 0, r: drawnRadius(n.degree, scale, maxRRef.current, open, screenMaxRef.current) + (open ? HALO_PX / scale : 0),
        text, w: labelWidth(text, open, metrics.font),
        priority: (near.has(n.id) ? 1000 : 0) + n.degree - (n.distance ?? 0) * 0.5,
        named: eligible.has(n.id) || hubs.has(n.id),
        landmark: hubs.has(n.id),
        force: open,
      };
    }), scale, metrics.px));
  }, []);
  placeRef.current = placeNow;
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const centreRef = useRef(centre);
  centreRef.current = centre;
  onSettledRef.current = () => {
    if (autoFitRef.current) fitNow(true);
    placeNow();
  };
  useEffect(() => {
    const raf = requestAnimationFrame(() => placeNow());
    return () => cancelAnimationFrame(raf);
  }, [transform.scale, near, placeNow]);
  // The node under the pointer: its name is drawn on top of everything,
  // on a plate, whether or not there was room for it.
  const [hovered, setHovered] = useState<string | null>(null);

  /** Pointer position in graph coordinates (before pan and zoom). */
  const toGraph = useCallback((clientX: number, clientY: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    const t = transformRef.current;
    if (!rect) return { x: 0, y: 0 };
    return {
      x: (clientX - rect.left - rect.width / 2 - t.x) / t.scale,
      y: (clientY - rect.top - rect.height / 2 - t.y) / t.scale,
    };
  }, []);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    // Native listener: React's wheel handler is passive, so it could not
    // stop the page behind the modal from scrolling.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      takeView();
      const rect = svg.getBoundingClientRect();
      const px = e.clientX - rect.left - rect.width / 2;
      const py = e.clientY - rect.top - rect.height / 2;
      setTransform((t) => {
        const scale = clamp(t.scale * wheelZoomFactor(e.deltaY), MIN_SCALE, MAX_SCALE);
        const k = scale / t.scale;
        return { scale, x: px - (px - t.x) * k, y: py - (py - t.y) * k };
      });
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    const ro = new ResizeObserver(() => setSize({ width: svg.clientWidth, height: svg.clientHeight }));
    ro.observe(svg);
    return () => { svg.removeEventListener("wheel", onWheel); ro.disconnect(); };
  }, [rawLinks, takeView]);

  /** Zoom by `k` about the middle of the canvas. */
  const zoomBy = useCallback((k: number) => {
    takeView();
    setGliding(true);
    setTransform((t) => {
      const scale = clamp(t.scale * k, MIN_SCALE, MAX_SCALE);
      const f = scale / t.scale;
      return { scale, x: t.x * f, y: t.y * f };
    });
  }, [takeView]);
  const fitButton = useCallback(() => { autoFitRef.current = true; fitNow(true); }, [fitNow]);

  /** Start (or restart) the background gesture from where the pointers stand now. */
  const anchor = useCallback(() => {
    const pts = [...pointersRef.current.values()];
    if (pts.length === 0) { gestureRef.current = null; return; }
    const c = pts.length >= 2 ? midpoint(pts[0], pts[1]) : pts[0];
    const t = transformRef.current;
    gestureRef.current = { x: c.x, y: c.y, tx: t.x, ty: t.y, dist: pts.length >= 2 ? distance(pts[0], pts[1]) : 0, scale: t.scale };
  }, []);

  const onSvgPointerDown = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    if ((e.target as Element).closest("[data-node]")) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    takeView();
    anchor();
  }, [anchor, takeView]);

  const onSvgPointerMove = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const g = gestureRef.current;
      const rect = svgRef.current?.getBoundingClientRect();
      if (!g || !rect) return;
      const pts = [...pointersRef.current.values()];
      const c = pts.length >= 2 ? midpoint(pts[0], pts[1]) : pts[0];
      const scale = pts.length >= 2 ? clamp(g.scale * pinchFactor(g.dist, distance(pts[0], pts[1])), MIN_SCALE, MAX_SCALE) : g.scale;
      // Keep the graph point that sat under the gesture's start still under
      // its current midpoint, as the wheel does for the cursor.
      const k = scale / g.scale;
      const px = g.x - rect.left - rect.width / 2;
      const py = g.y - rect.top - rect.height / 2;
      setTransform({ scale, x: px - (px - g.tx) * k + (c.x - g.x), y: py - (py - g.ty) * k + (c.y - g.y) });
      return;
    }
    const drag = dragRef.current;
    if (drag && drag.pointerId === e.pointerId) {
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > DRAG_THRESHOLD) {
        drag.moved = true;
        takeView();
        sim().alphaTarget(0.3).restart();
        setRunning(true);
      }
      if (!drag.moved) return;
      const node = nodesRef.current.find((n) => n.id === drag.id);
      if (node) { const p = toGraph(e.clientX, e.clientY); node.fx = p.x; node.fy = p.y; }
    }
  }, [sim, toGraph, takeView]);

  const onSvgPointerUp = useCallback((e: React.PointerEvent<SVGSVGElement>) => {
    if (pointersRef.current.delete(e.pointerId)) {
      // A finger lifted mid-pinch: carry on panning from where the rest stand.
      anchor();
      return;
    }
    const drag = dragRef.current;
    if (drag && drag.pointerId === e.pointerId) {
      dragRef.current = null;
      const node = nodesRef.current.find((n) => n.id === drag.id);
      if (drag.moved) {
        sim().alphaTarget(0);
        if (node && node.id !== centre) { node.fx = null; node.fy = null; }
      } else if (node) {
        onNavigate(node.id);
        onClose();
      }
    }
  }, [sim, centre, onNavigate, onClose, anchor]);

  const onNodePointerDown = useCallback((e: React.PointerEvent<SVGGElement>, id: string) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.stopPropagation();
    svgRef.current?.setPointerCapture(e.pointerId);
    dragRef.current = { pointerId: e.pointerId, id, x: e.clientX, y: e.clientY, moved: false };
    const node = nodesRef.current.find((n) => n.id === id);
    if (node) { node.fx = node.x; node.fy = node.y; }
  }, []);

  // ── Render ──────────────────────────────────────────────────────────────────
  const nodes = nodesRef.current;
  const links = linksRef.current;
  const { width, height } = size;
  const hint = rawLinks
    ? `${model.nodes.length} of ${model.total} notes · ${model.links.length} link${model.links.length === 1 ? "" : "s"}`
      + (model.hiddenOrphans ? ` · ${model.hiddenOrphans} orphan${model.hiddenOrphans === 1 ? "" : "s"} hidden` : "")
    : "";

  return (
    <div className={styles.overlay} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className={styles.modal} role="dialog" aria-label="Note graph">
        <div className={styles.toolbar}>
          <span className={styles.toolbarTitle}>{localMode ? "Local graph" : "Note graph"}</span>
          <span className={styles.toolbarHint}>{hint}</span>
          <button className={styles.closeBtn} onClick={onClose} title="Close (Esc)"><CloseIcon size={15} /></button>
        </div>

        <div className={styles.controls}>
          <div className="seg seg-sm" role="radiogroup" aria-label="Scope">
            <button className="seg-item" role="radio" aria-checked={!localMode}
              onClick={() => setMode("global")} title={`Every note (${shortcutFor("graph")})`}>Global</button>
            <button className="seg-item" role="radio" aria-checked={localMode}
              disabled={currentPath === null} onClick={() => setMode("local")}
              title={currentPath === null ? "Open a note to see its local graph" : `The open note and its neighbours (${shortcutFor("local-graph")})`}>Local</button>
          </div>
          {localMode && (
            <div className={styles.control}>
              <span className={styles.controlLabel} id="graph-depth">Depth</span>
              <div className="seg seg-sm" role="radiogroup" aria-labelledby="graph-depth">
                {Array.from({ length: MAX_DEPTH - MIN_DEPTH + 1 }, (_, i) => MIN_DEPTH + i).map((d) => (
                  <button key={d} className="seg-item" role="radio"
                    aria-checked={clampDepth(depth) === d} onClick={() => setDepth(d)} title={`${d} hop${d === 1 ? "" : "s"} from the open note`}>{d}</button>
                ))}
              </div>
            </div>
          )}
          <label className={styles.filterBox}>
            <SearchIcon size={13} />
            <input
              className={styles.filter}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter: title, tag:x, path:x, -tag:y"
              aria-label="Filter notes"
              autoFocus
              spellCheck={false}
            />
          </label>
          <div className={styles.control}>
            <span className={styles.controlLabel} id="graph-colour">Colour</span>
            <div className="seg seg-sm" role="radiogroup" aria-labelledby="graph-colour">
              {COLOR_OPTIONS.map((o) => (
                <button key={o.value} className="seg-item" role="radio"
                  aria-checked={colorBy === o.value} onClick={() => setColorBy(o.value)} title={`Colour nodes by ${o.label.toLowerCase()}`}>{o.label}</button>
              ))}
            </div>
          </div>
          {/* A local graph is links out from one note: it has no orphans. */}
          {!localMode && (
            <label className={`${styles.control} ${styles.check}`} title="Show notes with no links in this graph">
              <input type="checkbox" checked={showOrphans} onChange={(e) => setShowOrphans(e.target.checked)} />
              Orphans
            </label>
          )}
          <label className={`${styles.control} ${styles.check}`} title="Draw the edges a database's relations make — an expense to its category, a transfer to its accounts">
            <input type="checkbox" checked={showRelations} onChange={(e) => setShowRelations(e.target.checked)} />
            Relations
          </label>
          <label className={`${styles.control} ${styles.check}`} title="Include the files in templates/ — moulds for new notes, left out by default">
            <input type="checkbox" checked={showTemplates} onChange={(e) => setShowTemplates(e.target.checked)} />
            Templates
          </label>
          <button className={styles.playBtn} onClick={togglePlay} title={running ? "Stop the nodes moving" : "Let the nodes move and settle again"} aria-pressed={running}>
            {running ? "Pause layout" : "Resume layout"}
          </button>
        </div>

        {failed ? (
          <div className={styles.loading}>Could not read the links index.</div>
        ) : !rawLinks ? (
          <div className={styles.loading}>Building graph…</div>
        ) : (
          <div className={styles.canvas}>
            <svg
              ref={svgRef}
              className={styles.svg}
              onPointerDown={onSvgPointerDown}
              onPointerMove={onSvgPointerMove}
              onPointerUp={onSvgPointerUp}
              onPointerCancel={onSvgPointerUp}
            >
              <g className={gliding ? styles.glide : undefined}
                style={{ transform: `translate(${transform.x + width / 2}px, ${transform.y + height / 2}px) scale(${transform.scale})` }}>
                {links.map((l, i) => {
                  const s = l.source as SimNode, t = l.target as SimNode;
                  if (typeof s !== "object" || typeof t !== "object") return null;
                  // A relation is drawn fainter than a link someone wrote; the
                  // open note's own edges stronger than both.
                  const onFocus = focus !== null && (s.id === focus || t.id === focus);
                  const e = edgeEnds(s.x ?? 0, s.y ?? 0, rimRef.current(s, transform.scale), t.x ?? 0, t.y ?? 0, rimRef.current(t, transform.scale));
                  return <line key={i} ref={(el) => { edgeEls.current[i] = el; }} x1={e.x1} y1={e.y1} x2={e.x2} y2={e.y2}
                    className={`${styles.edge} ${(l as SimLink & { kind?: string }).kind === "relation" ? styles.edgeRelation : ""} ${onFocus ? styles.edgeFocus : ""}`} />;
                })}
                {nodes.map((n) => {
                  const isCentre = n.id === centre || (!centre && n.id === focus);
                  const r = drawnRadius(n.degree, transform.scale, maxR, isCentre, screenMax);
                  const color = colorBy === "none" ? "gray" : colorOf(n, colorBy, legend);
                  const dim = n.distance !== undefined && n.distance > 1 ? 1 - (n.distance - 1) * 0.2 : 1;
                  // A plain disc in its colour; an emoji only once the node is
                  // big enough on screen to read it, on a tint of that colour.
                  const icon = n.icon && showsIcon(r, transform.scale) ? n.icon : null;
                  const fill = nodeFill(color);
                  const paintVars = icon
                    ? { "--node-fill": `color-mix(in srgb, ${fill} 28%, var(--bg-panel))`, "--node-stroke": fill } as CSSProperties
                    : { "--node-fill": fill } as CSSProperties;
                  return (
                    <g key={n.id} data-node ref={(el) => { nodeEls.current.set(n.id, el); }}
                      className={`${styles.nodeGroup} ${isCentre ? styles.nodeCentre : ""} ${n.degree === 0 ? styles.nodeOrphan : ""}`}
                      transform={`translate(${n.x ?? 0},${n.y ?? 0})`} opacity={dim} style={paintVars}
                      onPointerDown={(e) => onNodePointerDown(e, n.id)}
                      onPointerEnter={() => setHovered(n.id)} onPointerLeave={() => setHovered((h) => (h === n.id ? null : h))}
                      role="button" tabIndex={-1} aria-label={n.title}>
                      <title>{n.title}{n.degree ? ` · ${n.degree} link${n.degree === 1 ? "" : "s"}` : ""}</title>
                      {isCentre && <circle r={r + HALO_PX / transform.scale} className={styles.nodeHalo} />}
                      <circle r={r} className={`${styles.nodeCircle} ${icon ? styles.nodeCircleIcon : ""}`} />
                      {icon && <text textAnchor="middle" dominantBaseline="central" fontSize={r * 1.05}>{icon}</text>}
                    </g>
                  );
                })}
                {/* Names on their own layer above every node and edge, each
                    edged with a halo of the canvas colour (edges pass under
                    it, so a name is never struck through, and no plate hides
                    the specks around it), on the side of its node it was
                    placed. The hovered name comes last, over everything; it
                    and the open note's sit on an outlined plate. */}
                <g className={styles.labels} aria-hidden>
                  {[...nodes.filter((n) => n.id !== hovered && (placed ? placed.has(n.id) : n.id === focus || n.id === centre)),
                    ...nodes.filter((n) => n.id === hovered)].map((n) => {
                    const isOpen = n.id === centre || n.id === focus;
                    const r = drawnRadius(n.degree, transform.scale, maxR, isOpen, screenMax) + (isOpen ? HALO_PX / transform.scale : 0);
                    const text = labelText(n.title, labelMax(nodes.length));
                    const outlined = n.id === hovered || isOpen;
                    const side: LabelSide = (n.id !== hovered && placed?.get(n.id)) || "below";
                    const k = 1 / transform.scale;
                    const { font, px } = labelMetrics(nodes.length);
                    const w = labelWidth(text, isOpen, font) ?? text.length * px.char * (isOpen ? 1.06 : 1);
                    const o = labelOrigin(side, 0, 0, r, w * k, px.height * k, px.gap * k, { x: px.plateX * k, y: px.plateY * k });
                    return (
                      <g key={n.id} ref={(el) => { labelEls.current.set(n.id, el); }} transform={`translate(${n.x ?? 0},${n.y ?? 0})`}
                        opacity={n.distance !== undefined && n.distance > 1 && !outlined ? 1 - (n.distance - 1) * 0.2 : 1}>
                        {outlined && (
                          <rect className={styles.labelPlate}
                            x={o.x - px.plateX * k} y={o.y - px.plateY * k}
                            width={(w + 2 * px.plateX) * k} height={(px.height + 2 * px.plateY) * k}
                            rx={4 * k} strokeWidth={k} />
                        )}
                        <text x={o.x + (w * k) / 2} y={o.y + (px.height - (px.height - font) / 2 - 1.5) * k} textAnchor="middle" fontSize={font * k}
                          strokeWidth={outlined ? 0 : LABEL_HALO_PX * k}
                          className={`${styles.nodeLabel} ${isOpen ? styles.nodeLabelOpen : ""} ${outlined ? styles.nodeLabelPlated : ""}`}>
                          {text}
                        </text>
                      </g>
                    );
                  })}
                </g>
              </g>
            </svg>
            <div className={styles.zoom} role="group" aria-label="Zoom">
              <button className={styles.zoomBtn} onClick={() => zoomBy(ZOOM_STEP)} title="Zoom in" aria-label="Zoom in"><ZoomInIcon /></button>
              <button className={styles.zoomBtn} onClick={() => zoomBy(1 / ZOOM_STEP)} title="Zoom out" aria-label="Zoom out"><ZoomOutIcon /></button>
              <button className={styles.zoomBtn} onClick={fitButton} title="Fit the graph to the window" aria-label="Fit to window"><FitIcon /></button>
            </div>
            {model.nodes.length === 0 && (
              <div className={styles.empty}>
                {filter.trim() ? "No notes match this filter." : localMode ? "This note has no links yet." : "No notes to show."}
              </div>
            )}
            {/* Two keys, apart: what the colours mean, and what the accent
                edges are. */}
            {(legend.length > 0 || focus) && (
              <div ref={legendRef} className={styles.keys}>
                {legend.length > 0 && (
                  <div className={styles.legend} aria-label={`Colour by ${colorBy}`}>
                    {legend.slice(0, legendOpen ? legend.length : LEGEND_MAX).map((e) => (
                      <span key={e.key} className={styles.legendItem} title={`${colorBy === "tag" ? `#${e.key}` : e.key} · ${e.count} note${e.count === 1 ? "" : "s"}`}>
                        <span className={styles.swatch} style={{ background: nodeFill(e.color) }} />
                        {legendLabel(e.key, colorBy)}
                        <span className={styles.legendCount}>{e.count}</span>
                      </span>
                    ))}
                    {legend.length > LEGEND_MAX && (
                      <button className={styles.legendMore} onClick={() => setLegendOpen((o) => !o)} aria-expanded={legendOpen}>
                        {legendOpen ? "Fewer" : `+${legend.length - LEGEND_MAX} more`}
                      </button>
                    )}
                  </div>
                )}
                {focus && (
                  <div className={`${styles.legend} ${styles.edgeKey}`} aria-label="Edges">
                    <span className={`${styles.legendItem} ${styles.legendEdge}`}>
                      <span className={styles.edgeSwatch} />
                      Links of the open note
                    </span>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

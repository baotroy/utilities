"use client";
import Breadcrumb from "@/components/Breadcrumbs/Breadcrumb";
import TextArea from "@/components/Input/TextArea";
import { CopyButton, ErrorText, Field, Intro } from "@/components/Tool/ui";
import clsx from "clsx";
import { FC, PointerEvent as ReactPointerEvent, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  MdCenterFocusStrong,
  MdFullscreen,
  MdFullscreenExit,
  MdImage,
  MdUnfoldLess,
  MdUnfoldMore,
  MdZoomIn,
  MdZoomOut,
} from "react-icons/md";
import {
  buildTree,
  Card as TreeCard,
  edgePath,
  HEADER_H,
  headerColors,
  Layout,
  layoutTree,
  Measure,
  PAD_X,
  parseInput,
  plural,
  ROW_H,
  SAMPLE,
  SWATCH,
  theme,
} from "./utils";

const MONO = `ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace`;
const SANS = `Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
const FONT_SIZE = 13;
const MIN_ZOOM = 0.1;
const MAX_ZOOM = 3;
/** Above this many cards, levels deeper than AUTO_DEPTH start collapsed. */
const AUTO_COLLAPSE_AT = 250;
const AUTO_DEPTH = 2;

let measureCtx: CanvasRenderingContext2D | null = null;
const measure: Measure = (text, bold) => {
  if (!measureCtx) measureCtx = document.createElement("canvas").getContext("2d");
  if (!measureCtx) return text.length * 7.8;
  measureCtx.font = bold ? `600 ${FONT_SIZE}px ${SANS}` : `${FONT_SIZE}px ${MONO}`;
  return measureCtx.measureText(text).width;
};

/** Follows the `dark` class the color mode switcher puts on <body>. */
function useDarkMode() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const read = () => setDark(document.body.classList.contains("dark"));
    read();
    const obs = new MutationObserver(read);
    obs.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);
  return dark;
}

interface View {
  x: number;
  y: number;
  k: number;
}

const ToolButton: FC<{ title: string; onClick: () => void; children: ReactNode; disabled?: boolean }> = ({
  title,
  onClick,
  children,
  disabled,
}) => (
  <button
    type="button"
    title={title}
    aria-label={title}
    disabled={disabled}
    onClick={onClick}
    className="flex h-8 min-w-8 cursor-pointer items-center justify-center rounded px-1.5 text-body hover:bg-gray-2 hover:text-primary disabled:cursor-default disabled:opacity-40 dark:text-bodydark2 dark:hover:bg-meta-4"
  >
    {children}
  </button>
);

const JsonDiagramComponent: FC = () => {
  const [text, setText] = useState(SAMPLE);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<TreeCard | null>(null);
  const [view, setView] = useState<View>({ x: 40, y: 40, k: 1 });
  const [fullscreen, setFullscreen] = useState(false);
  const [ready, setReady] = useState(false);
  const dark = useDarkMode();
  const colors = theme(dark);

  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);

  useEffect(() => setReady(true), []);

  const parsed = useMemo(() => parseInput(text), [text]);

  // Start each new document fully open, or open only the first levels when it is large.
  useEffect(() => {
    setSelected(null);
    if (parsed.value === undefined) return;
    const full = buildTree(parsed.value, "root", new Set());
    setCollapsed(
      full.total > AUTO_COLLAPSE_AT
        ? new Set(full.expandable.filter((e) => e.depth >= AUTO_DEPTH).map((e) => e.id))
        : new Set()
    );
  }, [parsed.value]);

  const tree = useMemo(
    () => (parsed.value === undefined ? undefined : buildTree(parsed.value, "root", collapsed)),
    [parsed.value, collapsed]
  );

  const layout: Layout | undefined = useMemo(
    () => (tree && ready ? layoutTree(tree.root, measure) : undefined),
    [tree, ready]
  );

  const fitView = useCallback(() => {
    const el = wrapRef.current;
    if (!el || !layout) return;
    const pad = 40;
    const k = Math.min(
      1,
      Math.max(MIN_ZOOM, Math.min((el.clientWidth - pad * 2) / layout.width, (el.clientHeight - pad * 2) / layout.height))
    );
    setView({
      k,
      x: (el.clientWidth - layout.width * k) / 2,
      y: Math.max(pad, (el.clientHeight - layout.height * k) / 2),
    });
  }, [layout]);

  // Re-fit when a new document is loaded (not on every collapse toggle).
  const lastFitted = useRef<unknown>(null);
  useEffect(() => {
    if (!layout || lastFitted.current === parsed.value) return;
    lastFitted.current = parsed.value;
    fitView();
  }, [layout, parsed.value, fitView]);

  const zoomAt = useCallback((factor: number, cx?: number, cy?: number) => {
    const el = wrapRef.current;
    if (!el) return;
    const px = cx ?? el.clientWidth / 2;
    const py = cy ?? el.clientHeight / 2;
    setView((v) => {
      const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, v.k * factor));
      const f = k / v.k;
      return { k, x: px - (px - v.x) * f, y: py - (py - v.y) * f };
    });
  }, []);

  // Wheel zooms around the cursor; it needs a non-passive listener to stop the page from scrolling.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
        zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - rect.left, e.clientY - rect.top);
      } else {
        setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === wrapRef.current?.parentElement);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  useEffect(() => {
    // The canvas changes size when entering or leaving full screen.
    const t = setTimeout(fitView, 50);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fullscreen]);

  const toggleFullscreen = () => {
    const box = wrapRef.current?.parentElement;
    if (!box) return;
    if (document.fullscreenElement) document.exitFullscreen();
    else box.requestFullscreen?.();
  };

  const onPointerDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false };
  };
  const onPointerMove = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    if (!d.moved) (e.currentTarget as Element).setPointerCapture(e.pointerId);
    d.moved = true;
    setView((v) => ({ ...v, x: d.vx + dx, y: d.vy + dy }));
  };
  const onPointerUp = () => {
    // Leave `moved` readable for the click handler that fires next.
    setTimeout(() => (drag.current = null));
  };
  const wasDrag = () => !!drag.current?.moved;

  const toggleRow = (id: string) => {
    if (wasDrag()) return;
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const expandAll = () => setCollapsed(new Set());
  const collapseAll = () => setCollapsed(new Set(tree?.expandable.filter((e) => e.depth >= 0).map((e) => e.id)));

  const exportImage = async (kind: "svg" | "png") => {
    const svg = svgRef.current;
    if (!svg || !layout) return;
    const pad = 24;
    const w = Math.ceil(layout.width + pad * 2);
    const h = Math.ceil(layout.height + pad * 2);
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    clone.setAttribute("width", String(w));
    clone.setAttribute("height", String(h));
    clone.setAttribute("viewBox", `0 0 ${w} ${h}`);
    clone.removeAttribute("class");
    clone.querySelector("[data-viewport]")?.setAttribute("transform", `translate(${pad},${pad})`);
    clone.querySelector("[data-background]")?.setAttribute("fill", colors.canvas);
    clone.querySelectorAll("[data-no-export]").forEach((n) => n.remove());
    const markup = new XMLSerializer().serializeToString(clone);
    const download = (href: string, name: string) => {
      const a = document.createElement("a");
      a.href = href;
      a.download = name;
      a.click();
    };
    if (kind === "svg") {
      const url = URL.createObjectURL(new Blob([markup], { type: "image/svg+xml" }));
      download(url, "json-diagram.svg");
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return;
    }
    const img = new Image();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
    await img.decode();
    const scale = Math.min(2, Math.sqrt(16_000_000 / (w * h)));
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(w * scale);
    canvas.height = Math.floor(h * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0);
    download(canvas.toDataURL("image/png"), "json-diagram.png");
  };

  const valueColor = (kind: string) =>
    kind === "number"
      ? colors.number
      : kind === "boolean"
        ? colors.boolean
        : kind === "null"
          ? colors.null
          : colors.text;

  const visibleCount = layout?.cards.length ?? 0;
  const selectedJson = selected ? JSON.stringify(selected.value, null, 2) : "";

  return (
    <>
      <Breadcrumb />
      <Intro>
        Paste JSON to see it as a graph: every object is a card, nested objects and arrays are linked to their own
        cards. Drag to move, scroll to zoom, click a <span className="font-mono">{"{n keys}"}</span> or{" "}
        <span className="font-mono">[n items]</span> row to fold it, and click a card to see its path. A JavaScript
        object literal copied from code works too.
      </Intro>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,2.2fr)]">
        <div>
          <Field
            label="JSON"
            right={
              <div className="flex gap-3 text-xs">
                <button type="button" className="cursor-pointer text-primary hover:underline" onClick={() => setText(SAMPLE)}>
                  Sample
                </button>
                <button
                  type="button"
                  className="cursor-pointer text-primary hover:underline"
                  onClick={() => parsed.value !== undefined && setText(JSON.stringify(parsed.value, null, 2))}
                >
                  Format
                </button>
                <button type="button" className="cursor-pointer text-primary hover:underline" onClick={() => setText("")}>
                  Clear
                </button>
              </div>
            }
          >
            <TextArea
              rows={26}
              value={text}
              onChange={(e) => setText(e.target.value)}
              isError={!!parsed.error}
              additionalClass="w-full font-mono text-sm leading-5"
            />
            <ErrorText>{parsed.error}</ErrorText>
            {parsed.lenient && (
              <p className="mt-2 text-xs text-bodydark dark:text-bodydark2">Read as a JavaScript object literal.</p>
            )}
          </Field>
          {selected && (
            <div className="rounded-lg border border-stroke bg-white p-3 dark:border-strokedark dark:bg-boxdark">
              <div className="mb-2 flex items-center gap-2">
                <span className="min-w-0 flex-1 break-all font-mono text-sm text-primary">{selected.path}</span>
                <CopyButton value={selected.path} label="Copy path" />
              </div>
              <div className="relative">
                <pre className="max-h-64 overflow-auto rounded bg-gray-2 p-2 font-mono text-xs dark:bg-meta-4">
                  {selectedJson}
                </pre>
                <span className="absolute right-2 top-2">
                  <CopyButton value={selectedJson} label="Copy value" />
                </span>
              </div>
            </div>
          )}
        </div>

        <div
          className={clsx(
            "flex flex-col overflow-hidden rounded-lg border border-stroke dark:border-strokedark",
            fullscreen ? "h-screen" : "h-[75vh] min-h-[480px]"
          )}
          style={{ background: colors.canvas }}
        >
          <div className="flex flex-wrap items-center gap-0.5 border-b border-stroke bg-white px-2 py-1 dark:border-strokedark dark:bg-boxdark">
            <ToolButton title="Zoom out" onClick={() => zoomAt(1 / 1.2)}>
              <MdZoomOut size={18} />
            </ToolButton>
            <button
              type="button"
              title="Reset zoom to 100%"
              onClick={() => zoomAt(1 / view.k)}
              className="w-12 cursor-pointer text-center text-xs tabular-nums text-body hover:text-primary dark:text-bodydark2"
            >
              {Math.round(view.k * 100)}%
            </button>
            <ToolButton title="Zoom in" onClick={() => zoomAt(1.2)}>
              <MdZoomIn size={18} />
            </ToolButton>
            <ToolButton title="Fit to screen" onClick={fitView} disabled={!layout}>
              <MdCenterFocusStrong size={18} />
            </ToolButton>
            <span className="mx-1 h-5 w-px bg-stroke dark:bg-strokedark" />
            <ToolButton title="Expand all" onClick={expandAll} disabled={!tree}>
              <MdUnfoldMore size={18} />
            </ToolButton>
            <ToolButton title="Collapse all" onClick={collapseAll} disabled={!tree}>
              <MdUnfoldLess size={18} />
            </ToolButton>
            <span className="mx-1 h-5 w-px bg-stroke dark:bg-strokedark" />
            <ToolButton title="Download PNG" onClick={() => exportImage("png")} disabled={!layout}>
              <MdImage size={18} />
              <span className="ml-1 text-xs">PNG</span>
            </ToolButton>
            <ToolButton title="Download SVG" onClick={() => exportImage("svg")} disabled={!layout}>
              <span className="text-xs">SVG</span>
            </ToolButton>
            <span className="ml-auto mr-1 text-xs text-bodydark dark:text-bodydark2">
              {tree && `${plural(visibleCount, "card")}${tree.total > visibleCount ? ` of ${tree.total}` : ""}`}
            </span>
            <ToolButton title={fullscreen ? "Exit full screen" : "Full screen"} onClick={toggleFullscreen}>
              {fullscreen ? <MdFullscreenExit size={18} /> : <MdFullscreen size={18} />}
            </ToolButton>
          </div>

          <div
            ref={wrapRef}
            className="relative min-h-0 flex-1 cursor-grab touch-none select-none active:cursor-grabbing"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onDoubleClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              zoomAt(1.5, e.clientX - rect.left, e.clientY - rect.top);
            }}
          >
            {!layout && (
              <p className="absolute inset-0 flex items-center justify-center text-sm text-bodydark dark:text-bodydark2">
                {parsed.error ? "Fix the JSON to see the diagram" : "Paste JSON on the left"}
              </p>
            )}
            <svg ref={svgRef} className="absolute inset-0 h-full w-full" fontSize={FONT_SIZE}>
              <defs>
                <pattern
                  id="json-diagram-dots"
                  width={22 * view.k}
                  height={22 * view.k}
                  patternUnits="userSpaceOnUse"
                  x={view.x}
                  y={view.y}
                >
                  <circle cx={1} cy={1} r={1} fill={colors.dot} />
                </pattern>
              </defs>
              <rect data-background width="100%" height="100%" fill="url(#json-diagram-dots)" />
              {layout && (
                <g data-viewport transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
                  <g fill="none" stroke={colors.edge} strokeWidth={1.2}>
                    {layout.edges.map((e) => (
                      <path key={e.id} d={edgePath(e)} />
                    ))}
                  </g>
                  {layout.cards.map((p) => {
                    const head = headerColors(p.card.colorIndex, dark);
                    const isSelected = selected?.id === p.card.id;
                    return (
                      <g
                        key={p.card.id}
                        transform={`translate(${p.x},${p.y})`}
                        className="cursor-pointer"
                        onClick={() => !wasDrag() && setSelected(isSelected ? null : p.card)}
                      >
                        <rect
                          width={p.w}
                          height={p.h}
                          rx={6}
                          fill={colors.card}
                          stroke={isSelected ? colors.selected : colors.border}
                          strokeWidth={isSelected ? 2 : 1}
                        />
                        <path
                          d={`M0,${HEADER_H} V6 Q0,0 6,0 H${p.w - 6} Q${p.w},0 ${p.w},6 V${HEADER_H} Z`}
                          fill={head.bg}
                        />
                        <text x={PAD_X} y={HEADER_H / 2} dy="0.35em" fill={head.fg} fontFamily={SANS} fontWeight={600}>
                          {p.titleText}
                          <title>{p.card.path}</title>
                        </text>
                        {p.rows.map((pr, i) => {
                          const { row } = pr;
                          const nested = row.kind === "object" || row.kind === "array";
                          const cy = pr.y + ROW_H / 2;
                          const isLast = i === p.rows.length - 1;
                          const valueX = PAD_X + pr.keyW + (row.color ? SWATCH + 6 : 0);
                          return (
                            <g
                              key={row.id}
                              onClick={
                                row.childCount > 0
                                  ? (e) => {
                                      e.stopPropagation();
                                      toggleRow(row.id);
                                    }
                                  : undefined
                              }
                            >
                              {nested && (
                                <rect
                                  x={0.5}
                                  y={pr.y}
                                  width={p.w - 1}
                                  height={isLast ? ROW_H - 6 : ROW_H}
                                  fill={colors.nestedRow}
                                />
                              )}
                              {nested && isLast && (
                                <path
                                  d={`M0.5,${pr.y + ROW_H - 6.5} V${pr.y + ROW_H - 6} Q0.5,${pr.y + ROW_H - 0.5} 6,${pr.y + ROW_H - 0.5} H${p.w - 6} Q${p.w - 0.5},${pr.y + ROW_H - 0.5} ${p.w - 0.5},${pr.y + ROW_H - 6} V${pr.y + ROW_H - 6.5} Z`}
                                  fill={colors.nestedRow}
                                />
                              )}
                              <line x1={0.5} x2={p.w - 0.5} y1={pr.y} y2={pr.y} stroke={colors.divider} />
                              <text x={PAD_X} y={cy} dy="0.35em" fontFamily={MONO} xmlSpace="preserve">
                                {pr.keyText && <tspan fill={colors.key}>{pr.keyText}</tspan>}
                              </text>
                              {row.color && (
                                <rect
                                  x={PAD_X + pr.keyW}
                                  y={cy - SWATCH / 2}
                                  width={SWATCH}
                                  height={SWATCH}
                                  rx={3}
                                  fill={row.color}
                                  stroke={colors.border}
                                />
                              )}
                              <text
                                x={valueX}
                                y={cy}
                                dy="0.35em"
                                fontFamily={MONO}
                                fill={valueColor(row.kind)}
                                fontStyle={row.kind === "null" ? "italic" : undefined}
                                xmlSpace="preserve"
                              >
                                {pr.valueText}
                                {pr.valueText !== row.text && <title>{row.text}</title>}
                              </text>
                              {row.childCount > 0 && (
                                <g transform={`translate(${p.w},${cy})`}>
                                  <title>{row.children.length ? "Collapse" : "Expand"}</title>
                                  <circle r={8} fill={colors.card} stroke={colors.border} />
                                  <text
                                    textAnchor="middle"
                                    dy="0.35em"
                                    fontFamily={MONO}
                                    fontSize={12}
                                    fill={colors.key}
                                  >
                                    {row.children.length ? "−" : "+"}
                                  </text>
                                </g>
                              )}
                            </g>
                          );
                        })}
                      </g>
                    );
                  })}
                </g>
              )}
            </svg>
          </div>
        </div>
      </div>
    </>
  );
};

export default JsonDiagramComponent;

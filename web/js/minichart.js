// Один мини-график на весь сайт: серая линия, а участок с точки split (за день или с начала года)
// зелёный или красный по знаку изменения, с точкой на конце. Только масштабирование для рисования.
const NS = "http://www.w3.org/2000/svg";

export function miniChart(values, { split = 0, change = null, w = 100, h = 36 } = {}) {
  const v = (values || []).filter(Number.isFinite);
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", `mini ${change > 0 ? "up" : change < 0 ? "down" : "flat"}`);
  svg.setAttribute("aria-hidden", "true");
  if (v.length < 2) return svg;
  const lo = Math.min(...v);
  const span = Math.max(...v) - lo || 1;
  const xy = v.map((y, i) => `${(i / (v.length - 1) * (w - 6) + 1).toFixed(1)},${(h - 4 - (y - lo) / span * (h - 8)).toFixed(1)}`);
  const path = (cls, pts) => {
    const p = document.createElementNS(NS, "path");
    p.setAttribute("class", cls);
    p.setAttribute("d", `M${pts.join(" L")}`);
    p.setAttribute("vector-effect", "non-scaling-stroke");
    svg.append(p);
  };
  const k = Math.min(Math.max(split, 0), v.length - 2);
  if (k > 0) path("mini-past", xy.slice(0, k + 1));
  path("mini-now", xy.slice(k));
  const end = document.createElementNS(NS, "path");   // точка: линия нулевой длины с круглыми концами не искажается при растяжении
  end.setAttribute("class", "mini-dot");
  end.setAttribute("d", `M${xy.at(-1)} l0,0`);
  end.setAttribute("vector-effect", "non-scaling-stroke");
  svg.append(end);
  return svg;
}

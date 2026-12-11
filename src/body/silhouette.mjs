import { Box3, Vector3 } from 'three';

const startY = .45, step = .0125, sections = 40;
const heightAt = index => startY + step * index;
const bound = (value, low, high) => Math.max(low, Math.min(high, value));

function surfaceName(surface) {
  return [surface.mesh.name, ...[].concat(surface.mesh.material ?? []).map(m => m.name)].join(' ');
}

/** Horizontal plane intersections expose the neck even on one coarse, unnamed mesh with few vertices. */
export function readSilhouette(surfaces, toUnit) {
  const crossings = Array.from({ length: sections }, () => [[], []]);
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  const faceTops = [], headParts = [], legParts = [[], []];
  const triangleCount = surfaces.reduce((n, s) => n + (s.geometry.index?.count ?? s.position.count)/3, 0);
  const stride = Math.max(1, Math.ceil(triangleCount/10000));

  function intersect(p, q) {
    if (p.y === q.y) return;
    const lo = Math.max(0, Math.ceil((Math.min(p.y, q.y)-startY)/step));
    const hi = Math.min(sections-1, Math.floor((Math.max(p.y, q.y)-startY)/step));
    for (let i = lo; i <= hi; i++) {
      const mix = (heightAt(i)-p.y)/(q.y-p.y);
      const x = p.x + (q.x-p.x)*mix, z = p.z + (q.z-p.z)*mix;
      if (Math.abs(x) < .18 && Math.abs(z) < .165) crossings[i][x < 0 ? 1 : 0].push(Math.abs(x));
    }
  }
  for (const surface of surfaces) {
    const name = surfaceName(surface);
    if (/hair|ponytail|fringe|bangs|scalp|髪|头发|頭髮/i.test(name)) continue;
    const { geometry, world } = surface, index = geometry.index;
    const box = new Box3();
    const count = index?.count ?? surface.position.count;
    for (let i = 0; i+2 < count; i += 3*stride) {
      a.fromArray(world, (index ? index.getX(i) : i)*3).applyMatrix4(toUnit);
      b.fromArray(world, (index ? index.getX(i+1) : i+1)*3).applyMatrix4(toUnit);
      c.fromArray(world, (index ? index.getX(i+2) : i+2)*3).applyMatrix4(toUnit);
      box.expandByPoint(a).expandByPoint(b).expandByPoint(c);
      intersect(a, b); intersect(b, c); intersect(c, a);
    }
    if (box.isEmpty()) continue;
    const size = box.getSize(a), center = box.getCenter(b);
    if (Math.abs(center.x) < .045 && size.x > .055 && size.y > .045 && size.y < .52 && box.min.y > .40) {
      const base = box.min.y + .085*(1-box.min.y);
      if (/(?:^|[^a-z])(?:head|face)(?:mesh|base)?(?:[^a-z]|$)|顔|头部|頭部/i.test(name)) faceTops.push(base);
      else if (box.max.y > .9) headParts.push(base);
    }
    const oneLeg = box.min.x > -.008 && center.x > .021 || box.max.x < .008 && center.x < -.021;
    if (oneLeg && Math.abs(center.x) < .15 && size.y > .10 && size.y > 1.55*Math.max(size.x, size.z) && box.max.y < .72) {
      legParts[center.x > 0 ? 0 : 1].push({ bottom: box.min.y, top: box.max.y });
    }
  }
  const widths = crossings.map(sides => {
    const halfWidths = sides.filter(hits => hits.length > 0).map(hits => {
      hits.sort((a,b) => a-b);
      return hits[Math.round((hits.length-1)*.89)];
    });
    return halfWidths.length ? Math.min(...halfWidths) : undefined;
  });
  const headCandidates = faceTops.length ? faceTops : headParts;
  headCandidates.sort((a,b) => a-b);
  const face = headCandidates.length ? headCandidates[Math.floor(headCandidates.length/2)] : undefined;
  let neck, skull, bestScore = .16;
  for (let i = 3; i < sections-3; i++) {
    const width = widths[i];
    if (!(width > .008 && width < .080)) continue;
    const below = Math.max(0, ...widths.slice(Math.max(0, i-8), i).filter(Number.isFinite));
    const above = Math.max(0, ...widths.slice(i+1, i+9).filter(Number.isFinite));
    const gain = Math.min(below, above)-width;
    if (gain < .009) continue;
    const threshold = width + gain*.47;
    let bottom = i, top = i;
    while (bottom > 0 && widths[bottom-1] <= threshold && i-bottom < 9) bottom--;
    while (top < sections-1 && widths[top+1] <= threshold && top-i < 9) top++;
    const chin = heightAt(top) + step*.6;
    if (face !== undefined && Math.abs(chin-face) > .085) continue;
    const score = gain/(width+.024) * (.80+.35*i/sections);
    if (score > bestScore) { bestScore = score; neck = heightAt(bottom)-step*.5; skull = chin; }
  }
  const head = face ?? skull;
  if (head !== undefined && (neck === undefined || head-neck < .014 || head-neck > .09)) {
    neck = head-bound(.25*(1-head), .019, .048);
  }
  return { head, neck, legParts,
    shoulderWidth(y) {
      const i = bound(Math.round((y-.051-startY)/step), 0, sections-1);
      return widths[i] ? bound(widths[i]*1.14, .058, .125) : .099;
    } };
}

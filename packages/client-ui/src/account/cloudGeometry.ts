// An orthographic view of a cloud built from smoothly joined spheres.
// Sample the volume once. Animation only projects its shell and contour lines.
const tau = Math.PI * 2;
const lobes = [
  [-.705, .10, .315], [-.495, -.105, .315], [.025, -.25, .485],
  [.545, -.035, .32], [.73, .125, .29],
  [-.42, .215, .20], [-.13, .195, .22], [.16, .195, .22], [.45, .215, .20],
] as const;
function distance(x: number, y: number, z: number) {
  let d = 2;
  for (const [cx, cy, r] of lobes) {
    const s = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2 + z * z) - r;
    const h = Math.max(0, .096 - Math.abs(s - d));
    d = Math.min(d, s) - h * h / .384;
  }
  return d;
}

function surface(x: number, y: number, z: number) {
  const d = distance(x, y, z);
  const dx = distance(x + .01, y, z) - d;
  const dy = distance(x, y + .01, z) - d;
  const dz = distance(x, y, z + .01) - d;
  const normal = Math.hypot(dx, dy, dz);
  const light = Math.max(0, (-dx * .5 - dy * .8 + dz * .32) / normal);
  const rim = Math.max(0, (dx * .8 - dy * .4 - dz * .2) / normal);
  const seed = Math.sin(x * 321 + z * 314 + y * 205) * 1234;
  return { x, y: y + .15, z, light, rim, random: seed - Math.floor(seed) };
}

const step = .046;
function blocks() {
  const points = [];
  for (let i = -23; i <= 23; i++) for (let j = -17; j <= 11; j++) {
    for (let k = -13; k <= 13; k++) {
      const x = i * step, y = j * step, z = k * step;
      const d = distance(x, y, z);
      if (d <= 0 && d >= -step * 1.1) points.push(surface(x, y, z));
    }
  }
  return points;
}

function contours() {
  const rings = [];
  for (let i = -76; i <= 76; i++) {
    const x = i / 75;
    const center = -.14 * Math.cos(x * 3.2);
    const ring = [];
    for (let j = 0; j <= 96; j++) {
      const y = Math.cos(j * tau / 96), z = Math.sin(j * tau / 96);
      let lo = 0, hi = 1;
      for (let n = 0; n < 11; n++) {
        const r = (lo + hi) / 2;
        if (distance(x, center + y * r, z * r) < 0) lo = r;
        else hi = r;
      }
      ring.push(surface(x, center + y * lo, z * lo));
    }
    rings.push(ring);
  }
  return rings;
}

type Point = ReturnType<typeof surface>;

export function cloudRenderer(ctx: CanvasRenderingContext2D) {
  const voxels = blocks();
  const rings = contours();
  const sky = Array.from({ length: 130 }, (_, i) => ({
    x: Math.sin(178.3 * i) * 1.48, y: Math.sin(156.9 * i) * 1.14, z: Math.cos(i * 72),
  }));
  return (mode: number, time: number, scale: number) => {
    const angle = .245 + .205 * Math.sin(time * .54);
    const tilt = .13 + .08 * Math.cos(time * .6);
    const c = Math.cos(angle), s = Math.sin(angle), a = Math.cos(tilt), b = Math.sin(tilt);
    function project(x: number, y: number, z: number) {
      const depth = z * c - x * s;
      return { x: x * c + z * s, y: y * a + depth * b, depth: depth * a - y * b };
    }
    ctx.setTransform(scale, 0, 0, scale, ctx.canvas.width / 2, ctx.canvas.height * .455 + scale * Math.sin(time * 1.24) * .033);
    ctx.fillStyle = "#eee";
    for (const p of sky) {
      const v = project(p.x, p.y, p.z);
      ctx.globalAlpha = .24 + .18 * Math.cos(time + p.z * 12);
      ctx.fillRect(v.x, v.y, .005, .005);
    }
    ctx.globalAlpha = 1;
    if (mode === 1 || mode === 2) {
      ctx.globalCompositeOperation = "lighter";
      for (const ring of rings) {
        ctx.beginPath();
        for (const p of ring) {
          const wave = Math.sin(8 * p.x - 2.3 * time + p.z * 3);
          const spread = mode === 2 ? (.145 + .13 * Math.cos(time * 1.5 + 4 * p.x)) * p.random ** 6 : .025;
          const v = project(p.x * (1 + spread), p.y + spread * wave, p.z + spread * Math.cos(5 * p.y + time));
          if (mode === 1) ctx.lineTo(v.x, v.y);
          else {
            ctx.globalAlpha = Math.min(1, Math.max(.06, .21 + .48 * v.depth + .34 * p.light + .27 * p.rim + .14 * wave));
            ctx.fillStyle = wave > .6 ? "#ffffff" : "#c8c8c8";
            const size = .004 + .006 * p.random;
            ctx.fillRect(v.x, v.y, size, size);
          }
        }
        if (mode === 1) {
          const pulse = Math.sin(time * 1.65 - ring[0]!.x * 6);
          ctx.lineWidth = .003;
          ctx.strokeStyle = pulse > .84 ? "#ffffff" : "#cccccc";
          ctx.globalAlpha = .21 + .13 * pulse;
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
      return;
    }
    const orbit = mode === 3;
    const ratio = orbit ? .69 : 1;
    function paths(front: boolean) {
      for (let n = 0; n < 3; n++) {
        ctx.beginPath();
        for (let i = 0; i <= 160; i++) {
          const phase = i * Math.PI / 160 + (front ? 0 : Math.PI);
          const x = Math.cos(phase) * (1.03 + n * .11);
          const y = Math.sin(phase) * .32;
          const rotation = .64 * Math.sin(time * .4 + 2 * n);
          ctx.lineTo(x * Math.cos(rotation) - y * Math.sin(rotation), x * Math.sin(rotation) + y * Math.cos(rotation));
        }
        ctx.strokeStyle = front ? "#ffffff88" : "#ffffff40";
        ctx.lineWidth = .004;
        ctx.stroke();
      }
    }
    if (orbit) paths(false);
    const unit = step * ratio * .49;
    const top = project(0, -unit, 0), right = project(-unit, 0, 0), near = project(0, 0, unit);
    const faces = [new Path2D(), new Path2D(), new Path2D()];
    for (const [index, [origin, u, v]] of [[top, right, near], [near, right, top], [right, top, near]].entries()) {
      const path = faces[index]!;
      for (const [i, j] of [[1, 1], [1, -1], [-1, -1], [-1, 1]] as const)
        path.lineTo(origin!.x + u!.x * i + v!.x * j, origin!.y + u!.y * i + v!.y * j);
      path.closePath();
    }
    function move(p: Point) {
      const wave = .5 + .5 * Math.sin(time * 1.35 - 3 * p.x);
      const scatter = orbit ? 0 : .46 * wave ** 3 * p.random ** 23;
      const v = project(p.x * (ratio + scatter), p.y * ratio - scatter, p.z * (ratio + scatter));
      const value = 45 + 166 * p.light + 29 * p.random;
      return { ...v, value, accent: scatter > .038 || (orbit && p.random > .96) };
    }
    const sorted = voxels.map(move).sort((p, q) => p.depth - q.depth);
    for (const v of sorted) {
      ctx.translate(v.x, v.y);
      for (let i = 0; i < 3; i++) {
        const l = Math.round((v.accent ? 252 : v.value) * (i === 0 ? 1 : i === 1 ? .76 : .43));
        ctx.fillStyle = "rgb(" + l + " " + l + " " + l + ")";
        ctx.fill(faces[i]!);
      }
      ctx.translate(-v.x, -v.y);
    }
    if (orbit) paths(true);
  };
}

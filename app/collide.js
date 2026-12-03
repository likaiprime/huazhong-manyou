// 2D collision for the visitor: COL_* meshes become footprints on the ground plane (three.js X/Z), floors become
// a walkable mask + height grid.  The visitor is a circle that slides along footprints and never leaves the mask.

import * as THREE from 'three';

const _v = new THREE.Vector3();

/** Andrew monotone chain. points: [[x, z], ...] -> convex hull, counter-clockwise in the (x, z) plane. */
export function convexHull(points) {
  const seen = new Set();
  const p = [];
  for (const q of points) {
    const k = Math.round(q[0] * 1e4) + ':' + Math.round(q[1] * 1e4);
    if (!seen.has(k)) {
      seen.add(k);
      p.push(q);
    }
  }
  p.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 1e-12) lower.pop();
    lower.push(q);
  }
  const upper = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 1e-12) upper.pop();
    upper.push(q);
  }
  upper.pop();
  lower.pop();
  return lower.concat(upper);
}

/** One collider footprint: a circle or a convex polygon. */
export class Footprint {
  constructor(name) {
    this.name = name;
    this.type = 'poly';
    this.pts = [];        // CCW [[x, z], ...]
    this.normals = [];    // outward edge normals
    this.cx = 0;
    this.cz = 0;
    this.r = 0;           // circle radius (type 'circle') or bounding radius
    this.minX = this.minZ = Infinity;
    this.maxX = this.maxZ = -Infinity;
    this.yMin = 0;
    this.yMax = 0;
  }

  /** Build from a COL_* mesh (any transform; only its ground-plane outline matters). */
  static fromMesh(mesh) {
    const pos = mesh.geometry?.attributes?.position;
    if (!pos) return null;
    mesh.updateWorldMatrix(true, false);
    const pts = [];
    let yMin = Infinity, yMax = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      _v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      pts.push([_v.x, _v.z]);
      if (_v.y < yMin) yMin = _v.y;
      if (_v.y > yMax) yMax = _v.y;
    }
    const hull = convexHull(pts);
    if (hull.length < 3) return null;
    const fp = new Footprint(mesh.name);
    fp.yMin = yMin;
    fp.yMax = yMax;
    for (const q of hull) {
      fp.minX = Math.min(fp.minX, q[0]);
      fp.maxX = Math.max(fp.maxX, q[0]);
      fp.minZ = Math.min(fp.minZ, q[1]);
      fp.maxZ = Math.max(fp.maxZ, q[1]);
    }
    fp.cx = (fp.minX + fp.maxX) / 2;
    fp.cz = (fp.minZ + fp.maxZ) / 2;
    let rMin = Infinity, rMax = 0;
    for (const q of hull) {
      const d = Math.hypot(q[0] - fp.cx, q[1] - fp.cz);
      rMin = Math.min(rMin, d);
      rMax = Math.max(rMax, d);
    }
    const shape = String(mesh.userData.shape || '').toLowerCase();
    if (shape.startsWith('cyl') && rMax > 0 && (rMax - rMin) / rMax < 0.06) {
      fp.type = 'circle';
      fp.r = (rMin + rMax) / 2;           // vertices of a regular polygon lie on the circle
    } else {
      fp.type = 'poly';
      fp.r = rMax;
      fp.pts = hull;
      for (let i = 0; i < hull.length; i++) {
        const a = hull[i], b = hull[(i + 1) % hull.length];
        const ex = b[0] - a[0], ez = b[1] - a[1];
        const l = Math.hypot(ex, ez) || 1;
        fp.normals.push([ez / l, -ex / l]);   // outward for a CCW polygon
      }
    }
    return fp;
  }

  /** Push-out vector [dx, dz] for a circle (x, z, r) or null when it does not touch. */
  push(x, z, r) {
    if (x < this.minX - r || x > this.maxX + r || z < this.minZ - r || z > this.maxZ + r) return null;
    if (this.type === 'circle') {
      const dx = x - this.cx, dz = z - this.cz;
      const d = Math.hypot(dx, dz), need = this.r + r;
      if (d >= need) return null;
      if (d < 1e-6) return [need, 0];
      return [(dx / d) * (need - d), (dz / d) * (need - d)];
    }
    const pts = this.pts, nrm = this.normals, n = pts.length;
    let inside = true, bestD = -Infinity, bestI = 0;
    for (let i = 0; i < n; i++) {
      const d = (x - pts[i][0]) * nrm[i][0] + (z - pts[i][1]) * nrm[i][1];
      if (d > 0) inside = false;
      if (d > bestD) {
        bestD = d;
        bestI = i;
      }
    }
    if (bestD >= r) return null;
    if (inside) return [nrm[bestI][0] * (r - bestD), nrm[bestI][1] * (r - bestD)];
    // outside: closest point on the boundary
    let best = Infinity, qx = 0, qz = 0;
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      const ex = b[0] - a[0], ez = b[1] - a[1];
      const l2 = ex * ex + ez * ez || 1;
      let t = ((x - a[0]) * ex + (z - a[1]) * ez) / l2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = a[0] + ex * t, pz = a[1] + ez * t;
      const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
      if (d2 < best) {
        best = d2;
        qx = px;
        qz = pz;
      }
    }
    const d = Math.sqrt(best);
    if (d >= r) return null;
    if (d < 1e-6) return [nrm[bestI][0] * r, nrm[bestI][1] * r];
    return [((x - qx) / d) * (r - d), ((z - qz) / d) * (r - d)];
  }
}

/** Walkable mask + floor height sampled on a regular grid, rasterised from the meshes tagged kind="floor". */
export class WalkGrid {
  constructor(minX, minZ, maxX, maxZ, cell = 0.1) {
    const maxCells = 1600;
    const span = Math.max(maxX - minX, maxZ - minZ, cell);
    this.cell = Math.max(cell, span / maxCells);
    this.minX = minX - this.cell * 2;
    this.minZ = minZ - this.cell * 2;
    this.nx = Math.ceil((maxX - minX) / this.cell) + 4;
    this.nz = Math.ceil((maxZ - minZ) / this.cell) + 4;
    this.mask = new Uint8Array(this.nx * this.nz);
    this.h = new Float32Array(this.nx * this.nz).fill(-Infinity);
    this.cells = 0;
  }

  static fromMeshes(meshes) {
    const box = new THREE.Box3();
    for (const m of meshes) {
      m.updateWorldMatrix(true, false);
      box.expandByObject(m);
    }
    if (box.isEmpty()) return null;
    const grid = new WalkGrid(box.min.x, box.min.z, box.max.x, box.max.z);
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (const m of meshes) {
      const g = m.geometry, pos = g?.attributes?.position;
      if (!pos) continue;
      const idx = g.index;
      const n = idx ? idx.count : pos.count;
      for (let i = 0; i + 2 < n; i += 3) {
        const ia = idx ? idx.getX(i) : i, ib = idx ? idx.getX(i + 1) : i + 1, ic = idx ? idx.getX(i + 2) : i + 2;
        a.fromBufferAttribute(pos, ia).applyMatrix4(m.matrixWorld);
        b.fromBufferAttribute(pos, ib).applyMatrix4(m.matrixWorld);
        c.fromBufferAttribute(pos, ic).applyMatrix4(m.matrixWorld);
        grid.addTriangle(a, b, c);
      }
    }
    grid.dilate();
    return grid;
  }

  addTriangle(a, b, c) {
    // only surfaces that face up count as floor (normal.y of the unnormalised cross product, sign only)
    const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
    const vx = c.x - a.x, vy = c.y - a.y, vz = c.z - a.z;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-12 || ny / len < 0.5) return;
    const cs = this.cell;
    const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x, c.x) - this.minX) / cs));
    const i1 = Math.min(this.nx - 1, Math.ceil((Math.max(a.x, b.x, c.x) - this.minX) / cs));
    const j0 = Math.max(0, Math.floor((Math.min(a.z, b.z, c.z) - this.minZ) / cs));
    const j1 = Math.min(this.nz - 1, Math.ceil((Math.max(a.z, b.z, c.z) - this.minZ) / cs));
    const den = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z);
    if (Math.abs(den) < 1e-12) return;
    const eps = -0.02;
    for (let j = j0; j <= j1; j++) {
      const pz = this.minZ + (j + 0.5) * cs;
      for (let i = i0; i <= i1; i++) {
        const px = this.minX + (i + 0.5) * cs;
        const w0 = ((b.z - c.z) * (px - c.x) + (c.x - b.x) * (pz - c.z)) / den;
        const w1 = ((c.z - a.z) * (px - c.x) + (a.x - c.x) * (pz - c.z)) / den;
        const w2 = 1 - w0 - w1;
        if (w0 < eps || w1 < eps || w2 < eps) continue;
        const k = j * this.nx + i;
        const y = w0 * a.y + w1 * b.y + w2 * c.y;
        if (!this.mask[k]) {
          this.mask[k] = 1;
          this.cells++;
        }
        if (y > this.h[k]) this.h[k] = y;
      }
    }
  }

  /** grow by one cell so hairline gaps between floor pieces do not block the way */
  dilate() {
    const { nx, nz, mask, h } = this;
    const src = mask.slice();
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        if (src[k]) continue;
        let best = -Infinity;
        if (i > 0 && src[k - 1]) best = Math.max(best, h[k - 1]);
        if (i < nx - 1 && src[k + 1]) best = Math.max(best, h[k + 1]);
        if (j > 0 && src[k - nx]) best = Math.max(best, h[k - nx]);
        if (j < nz - 1 && src[k + nx]) best = Math.max(best, h[k + nx]);
        if (best > -Infinity) {
          mask[k] = 1;
          h[k] = best;
        }
      }
    }
  }

  _index(x, z) {
    const i = Math.floor((x - this.minX) / this.cell), j = Math.floor((z - this.minZ) / this.cell);
    if (i < 0 || j < 0 || i >= this.nx || j >= this.nz) return -1;
    return j * this.nx + i;
  }

  walkable(x, z) {
    const k = this._index(x, z);
    return k >= 0 && this.mask[k] === 1;
  }

  /** floor height under (x, z) or null */
  height(x, z) {
    const k = this._index(x, z);
    return k >= 0 && this.mask[k] === 1 ? this.h[k] : null;
  }
}

/** All colliders of a world. */
export class Colliders {
  constructor() {
    this.list = [];
    this.grid = null;       // WalkGrid | null
  }

  add(fp) {
    if (fp) this.list.push(fp);
  }

  /** Resolve a circle against every footprint. Returns [x, z]. */
  resolve(x, z, r) {
    for (let it = 0; it < 4; it++) {
      let moved = false;
      for (const fp of this.list) {
        const d = fp.push(x, z, r);
        if (d) {
          x += d[0];
          z += d[1];
          moved = true;
        }
      }
      if (!moved) break;
    }
    return [x, z];
  }

  /** Move a circle from (x0, z0) by (dx, dz) with sliding; never leaves the walk mask. Returns [x, z]. */
  move(x0, z0, dx, dz, r) {
    const dist = Math.hypot(dx, dz);
    const steps = Math.max(1, Math.ceil(dist / (r * 0.5)));
    let x = x0, z = z0;
    for (let s = 0; s < steps; s++) {
      const px = x, pz = z;
      let [nx, nz] = this.resolve(x + dx / steps, z + dz / steps, r);
      const g = this.grid;
      if (g && g.walkable(px, pz) && !g.walkable(nx, nz)) {
        // slide along the edge of the floor: keep whichever axis stays on it
        if (g.walkable(nx, pz)) nz = pz;
        else if (g.walkable(px, nz)) nx = px;
        else {
          nx = px;
          nz = pz;
        }
      }
      x = nx;
      z = nz;
    }
    return [x, z];
  }

  /** true when a circle at (x, z) touches nothing and stands on the floor */
  free(x, z, r) {
    for (const fp of this.list) if (fp.push(x, z, r)) return false;
    return !this.grid || this.grid.walkable(x, z);
  }
}

/**
 * Binary STL: the solids' triangles, in millimetres. A triangle mesh, not
 * exact CAD data: curved faces are flat facets at the view's tolerance, and
 * there are no faces, edges or features to edit. Pure, so it is tested
 * without a browser (tests/cad-exports.spec.ts).
 */

export interface TrianglePart {
  /** x, y, z of each vertex, mm. */
  positions: ArrayLike<number>;
  /** Three vertex indices per triangle. */
  indices: ArrayLike<number>;
}

/** The 80-byte header, which STL readers show but never read as data: plain ASCII, never starting "solid" (that marks text STL). */
export function stlHeader(text: string): Uint8Array {
  const header = new Uint8Array(80);
  const ascii = text.replace(/[^\x20-\x7e]/g, '?').replace(/^solid/i, 'Solid:').slice(0, 80);
  for (let i = 0; i < ascii.length; i++) header[i] = ascii.charCodeAt(i);
  return header;
}

export function binaryStl(parts: readonly TrianglePart[], headerText: string): ArrayBuffer {
  const triangles = parts.reduce((n, p) => n + Math.floor(p.indices.length / 3), 0);
  const buffer = new ArrayBuffer(84 + 50 * triangles);
  new Uint8Array(buffer, 0, 80).set(stlHeader(headerText));
  const view = new DataView(buffer);
  view.setUint32(80, triangles, true);
  let at = 84;
  for (const { positions: p, indices: ix } of parts) {
    for (let t = 0; t + 2 < ix.length; t += 3) {
      const [a, b, c] = [ix[t] * 3, ix[t + 1] * 3, ix[t + 2] * 3];
      // The facet normal from the winding (OpenCASCADE's triangles face outward).
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
      const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;
      for (const v of [nx, ny, nz, p[a], p[a + 1], p[a + 2], p[b], p[b + 1], p[b + 2], p[c], p[c + 1], p[c + 2]]) {
        view.setFloat32(at, v, true);
        at += 4;
      }
      view.setUint16(at, 0, true);
      at += 2;
    }
  }
  return buffer;
}

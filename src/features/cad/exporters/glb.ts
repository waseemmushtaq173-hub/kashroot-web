/**
 * GLB (binary glTF 2.0) of what the view shows: the solids and what stands
 * in chambers (bins, cartons, racking, cooling units), with their colours.
 * A triangle mesh for web and AR viewers, not exact CAD data. glTF is in
 * metres with Y up, so the model (millimetres, Z up) is scaled and turned
 * on the way out; the view itself is not changed.
 */
import { Group, type Object3D } from 'three';

/** Objects drawn for editing only, never exported: the see-through input of an operation. */
export const NOT_EXPORTED = 'kf-not-exported';

export async function exportGlb(model: Object3D): Promise<ArrayBuffer> {
  const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
  const copy = model.clone(true);
  copy.traverse((o) => {
    if (o.name === NOT_EXPORTED) o.visible = false;
  });
  const root = new Group();
  root.name = 'KashForge model';
  // Millimetres to metres; Z up to Y up.
  root.scale.setScalar(0.001);
  root.rotation.x = -Math.PI / 2;
  root.add(copy);
  root.updateMatrixWorld(true);
  const out = await new GLTFExporter().parseAsync(root, { binary: true, onlyVisible: true });
  if (!(out instanceof ArrayBuffer)) throw new Error('The GLB writer did not return a binary file.');
  return out;
}

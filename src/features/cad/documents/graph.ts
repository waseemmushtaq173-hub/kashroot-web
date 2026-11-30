/**
 * The model's dependency graph.
 *
 * An operation names the features it is built from (its inputs). Two rules
 * keep the graph simple and the model unambiguous:
 *
 * 1. Inputs come earlier in the feature list. Building in list order then
 *    always has every input ready, and a loop is impossible.
 * 2. A feature is the input of at most one operation. A solid that went
 *    into a Cut is part of that Cut; it cannot also go into a Union.
 * 3. Extrude and Revolve take a sketch; every other operation takes solids.
 *
 * Features that are no one's input are the model's bodies: the solids you
 * see. Inputs stay editable, and the operations built from them follow.
 */
import type { Feature } from '@/features/cad/documents/features';

export function featureInputs(feature: Feature): string[] {
  switch (feature.type) {
    case 'boolean':
      return [feature.params.target, ...feature.params.tools];
    case 'shell':
    case 'fillet':
    case 'chamfer':
    case 'transform':
    case 'extrude':
    case 'revolve':
      return [feature.params.target];
    default:
      return [];
  }
}

/** Bodies that are shown in the view, in model order. */
export function shownBodyIds(features: readonly Feature[]): string[] {
  const shown = new Set(features.filter((f) => f.visible).map((f) => f.id));
  return bodyIds(features).filter((id) => shown.has(id));
}

/** For each feature used as an input: the operation that uses it. */
export function consumersOf(features: readonly Feature[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const f of features) for (const input of featureInputs(f)) if (!map.has(input)) map.set(input, f.id);
  return map;
}

/** Features that are no one's input, in model order: the solids you see. */
export function bodyIds(features: readonly Feature[]): string[] {
  const consumed = consumersOf(features);
  return features.filter((f) => !consumed.has(f.id)).map((f) => f.id);
}

/** Every feature built, directly or further along, from the given one. */
export function downstreamOf(features: readonly Feature[], id: string): Set<string> {
  const out = new Set<string>();
  let frontier = new Set([id]);
  while (frontier.size > 0) {
    const next = new Set<string>();
    for (const f of features) {
      if (out.has(f.id)) continue;
      if (featureInputs(f).some((input) => frontier.has(input))) {
        out.add(f.id);
        next.add(f.id);
      }
    }
    frontier = next;
  }
  return out;
}

/** Extrude and Revolve are built from a sketch; every other operation from solids. */
/**
 * What kind of body a feature makes: a solid that operations can take, a
 * sketch for Extrude and Revolve, or a chamber or cold store, which is
 * edited only in its own panel (what stands inside follows its parameters).
 */
export function bodyKind(feature: Pick<Feature, 'type'>): 'solid' | 'sketch' | 'chamber' {
  return feature.type === 'sketch' ? 'sketch' : feature.type === 'chamber' || feature.type === 'store' ? 'chamber' : 'solid';
}

export function needsSketchInputs(feature: Pick<Feature, 'type'>): boolean {
  return feature.type === 'extrude' || feature.type === 'revolve';
}

export type GraphCheck = { ok: true } | { ok: false; error: string };

/** Check the rules above, plus unique ids. Messages name features as people see them. */
export function validateGraph(features: readonly Feature[]): GraphCheck {
  const index = new Map<string, number>();
  for (const [i, f] of features.entries()) {
    if (index.has(f.id)) return { ok: false, error: `Two features share the id "${f.id}".` };
    index.set(f.id, i);
  }
  const usedBy = new Map<string, string>();
  for (const [i, f] of features.entries()) {
    const inputs = featureInputs(f);
    if (new Set(inputs).size !== inputs.length) return { ok: false, error: `${f.name} uses the same solid twice.` };
    for (const input of inputs) {
      const at = index.get(input);
      if (at === undefined) return { ok: false, error: `${f.name} needs a solid that is not in the model.` };
      if (at >= i) return { ok: false, error: `${f.name} needs ${features[at].name}, which comes after it.` };
      const source = features[at];
      if (bodyKind(source) === 'chamber') return { ok: false, error: `${f.name} cannot take ${source.name}: a chamber or cold store is changed only in its own panel.` };
      if (needsSketchInputs(f) && source.type !== 'sketch') return { ok: false, error: `${f.name} needs a sketch, and ${source.name} is a solid.` };
      if (!needsSketchInputs(f) && source.type === 'sketch') {
        return { ok: false, error: `${f.name} needs solids, and ${source.name} is a sketch. Extrude or revolve it first.` };
      }
      const other = usedBy.get(input);
      if (other) return { ok: false, error: `${features[at].name} is already part of ${other}.` };
      usedBy.set(input, f.name);
    }
  }
  return { ok: true };
}

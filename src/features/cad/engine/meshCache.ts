/**
 * Display meshes for the viewport, rebuilt from worker results. A cache in
 * the plain sense: losing it loses nothing, because the worker can always
 * mesh the features again.
 *
 * It owns the three.js geometries and disposes them when they are replaced
 * or removed. Components read it through subscribe/getVersion
 * (useSyncExternalStore).
 */
import { BufferAttribute, BufferGeometry } from 'three';

import type { BuiltEvent, FeatureResult } from '@/features/cad/engine/protocol';

export interface MeshEntry {
  key: string;
  geometry: BufferGeometry;
  edges: BufferGeometry;
  /** Triangle ranges per OpenCASCADE face (start, count, faceId, …), for face picking later. */
  faceGroups: Int32Array;
}

function toEntry(result: Extract<FeatureResult, { state: 'ok' }>): MeshEntry {
  const m = result.mesh;
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(m.positions, 3));
  geometry.setAttribute('normal', new BufferAttribute(m.normals, 3));
  geometry.setIndex(new BufferAttribute(m.indices, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  const edges = new BufferGeometry();
  edges.setAttribute('position', new BufferAttribute(m.edges, 3));
  edges.computeBoundingSphere();
  return { key: result.key, geometry, edges, faceGroups: m.faceGroups };
}

export class MeshCache {
  private readonly entries = new Map<string, MeshEntry>();
  private readonly listeners = new Set<() => void>();
  private version = 0;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getVersion = (): number => this.version;

  get(id: string): MeshEntry | undefined {
    return this.entries.get(id);
  }

  get size(): number {
    return this.entries.size;
  }

  /** Apply a build: new meshes replace old ones; failed rebuilds keep the last good mesh. */
  apply(event: Pick<BuiltEvent, 'results' | 'removed'>): void {
    let changed = false;
    for (const id of event.removed) changed = this.drop(id) || changed;
    for (const result of event.results) {
      if (result.state !== 'ok') continue;
      this.drop(result.id);
      this.entries.set(result.id, toEntry(result));
      changed = true;
    }
    if (changed) this.bump();
  }

  clear(): void {
    if (this.entries.size === 0) return;
    for (const id of [...this.entries.keys()]) this.drop(id);
    this.bump();
  }

  private drop(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;
    entry.geometry.dispose();
    entry.edges.dispose();
    this.entries.delete(id);
    return true;
  }

  private bump() {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }
}

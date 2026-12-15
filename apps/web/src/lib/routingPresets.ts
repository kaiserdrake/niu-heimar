import type { RoutingConfig, RoutingPreset } from '../types';

/**
 * The hub only ever reads `roles` / `taskRoutes`. A preset is a saved copy of those two tables;
 * lead orchestrator targets and policy flags are shared by all presets.
 */

function newId(): string {
  // Not crypto.randomUUID: the app is also served over plain HTTP, where it is unavailable.
  return `preset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function snapshot(routing: RoutingConfig, id: string, name: string): RoutingPreset {
  return structuredClone({ id, name, roles: routing.roles, taskRoutes: routing.taskRoutes });
}

/** Writes the live tables back into the active preset. */
export function syncActivePreset(routing: RoutingConfig): RoutingConfig {
  if (!routing.presets?.length) return routing;
  return {
    ...routing,
    presets: routing.presets.map((p) => (p.id === routing.activePresetId ? snapshot(routing, p.id, p.name) : p)),
  };
}

/** Copies the current tables into a new active preset. The first copy also keeps the original as "Default". */
export function copyToNewPreset(routing: RoutingConfig, name: string): RoutingConfig {
  const existing = routing.presets?.length
    ? syncActivePreset(routing).presets!
    : [snapshot(routing, newId(), 'Default')];
  const created = snapshot(routing, newId(), name);
  return { ...routing, presets: [...existing, created], activePresetId: created.id };
}

export function switchPreset(routing: RoutingConfig, id: string): RoutingConfig {
  const synced = syncActivePreset(routing);
  const target = synced.presets?.find((p) => p.id === id);
  if (!target) return routing;
  const { roles, taskRoutes } = structuredClone(target);
  return { ...synced, roles, taskRoutes, activePresetId: id };
}

export function renamePreset(routing: RoutingConfig, id: string, name: string): RoutingConfig {
  return { ...routing, presets: routing.presets?.map((p) => (p.id === id ? { ...p, name } : p)) };
}

/** Deletes the active preset and switches to the first remaining one. The last preset stays. */
export function deleteActivePreset(routing: RoutingConfig): RoutingConfig {
  const rest = routing.presets?.filter((p) => p.id !== routing.activePresetId) ?? [];
  if (rest.length === 0 || rest.length === routing.presets?.length) return routing;
  const { roles, taskRoutes } = structuredClone(rest[0]);
  return { ...routing, roles, taskRoutes, presets: rest, activePresetId: rest[0].id };
}

/** What the page shows: the viewed preset's tables, with the rest of the config unchanged. */
export function viewConfig(routing: RoutingConfig, viewId?: string): RoutingConfig {
  if (!viewId || viewId === routing.activePresetId) return routing;
  const target = routing.presets?.find((p) => p.id === viewId);
  if (!target) return routing;
  const { roles, taskRoutes } = structuredClone(target);
  return { ...routing, roles, taskRoutes, activePresetId: viewId };
}

/**
 * Saves an edit made on the viewed preset. Viewing the active preset writes the live tables; viewing any
 * other preset changes only that preset and leaves the live tables and the active preset alone.
 */
export function commitView(live: RoutingConfig, viewId: string | undefined, next: RoutingConfig): RoutingConfig {
  if (!viewId || viewId === live.activePresetId || !live.presets?.some((p) => p.id === viewId)) {
    return syncActivePreset(next);
  }
  const edited = snapshot(next, viewId, live.presets.find((p) => p.id === viewId)!.name);
  return {
    ...next,
    roles: live.roles,
    taskRoutes: live.taskRoutes,
    activePresetId: live.activePresetId,
    presets: syncActivePreset(live).presets!.map((p) => (p.id === viewId ? edited : p)),
  };
}

/** Copies the viewed preset into a new one without activating it. The first copy also keeps the live tables as "Default". */
export function copyPreset(live: RoutingConfig, viewId: string | undefined, name: string): { routing: RoutingConfig; id: string } {
  const base = live.presets?.length ? syncActivePreset(live) : { ...live, presets: [snapshot(live, newId(), 'Default')] };
  const activePresetId = base.activePresetId ?? base.presets![0].id;
  const source = base.presets!.find((p) => p.id === viewId) ?? base.presets!.find((p) => p.id === activePresetId)!;
  const created = snapshot(source as unknown as RoutingConfig, newId(), name);
  return { routing: { ...base, activePresetId, presets: [...base.presets!, created] }, id: created.id };
}

/** Deletes one preset. Deleting the active one activates the first remaining preset. The last preset stays. */
export function deletePreset(live: RoutingConfig, id: string): RoutingConfig {
  const rest = live.presets?.filter((p) => p.id !== id) ?? [];
  if (rest.length === 0 || rest.length === live.presets?.length) return live;
  if (id !== live.activePresetId) return { ...live, presets: rest };
  const { roles, taskRoutes } = structuredClone(rest[0]);
  return { ...live, roles, taskRoutes, presets: rest, activePresetId: rest[0].id };
}

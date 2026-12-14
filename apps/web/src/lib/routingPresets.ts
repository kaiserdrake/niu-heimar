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

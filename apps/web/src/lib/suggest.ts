import type { RoutingConfig, SkillRecord } from '../types';

/** Every word of the query must appear, so "delegate ui" finds "/delegate ui-design". */
export function matchesQuery(haystack: string, query: string): boolean {
  const hay = haystack.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => hay.includes(word));
}

/** A finished "/delegate <route> …" or "/skill " needs no more suggestions, so Enter is free again. */
export function isCompletedSlash(text: string, routing: RoutingConfig | null | undefined, skills: SkillRecord[]): boolean {
  const routed = /^\/(?:delegate|route) (\S+)\s/.exec(text);
  if (routed && (routing?.roles?.[routed[1]] || routing?.taskRoutes?.[routed[1]])) return true;
  return skills.some((sk) => text.startsWith(`${sk.slug} `));
}

/** The "/…" token ending at the caret. Only commands that take an argument may contain a space. */
export const INLINE_SLASH = /(^|[\s(])(\/(?:(?:delegate|route) [\w-]*|[\w-]*))$/;

/** The "@…" token ending at the caret; the leading boundary keeps e-mail addresses out. */
export const INLINE_MENTION = /(^|[\s(])@([\w./-]*)$/;

export interface ModelMention {
  /** Model name without its vendor prefix, as typed after "@". */
  name: string;
  provider: string;
  /** Routes that use the model; also searchable. */
  roles: string[];
}

/** The models agents can run on, taken from the routing table. */
export function modelMentions(routing: RoutingConfig | null | undefined): ModelMention[] {
  if (!routing) return [];
  const byName = new Map<string, ModelMention>();
  const add = (target: { provider: string; model: string } | undefined, role: string) => {
    const name = target?.model.split('/').pop();
    if (!target || !name || name === 'default' || name === 'auto') return;
    const entry = byName.get(name) ?? { name, provider: target.provider, roles: [] };
    if (!entry.roles.includes(role)) entry.roles.push(role);
    byName.set(name, entry);
  };
  add(routing.defaultOrchestrator, 'lead');
  for (const [key, rule] of [...Object.entries(routing.roles || {}), ...Object.entries(routing.taskRoutes || {})]) {
    add(rule.default, key);
    add(rule.fallback, key);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

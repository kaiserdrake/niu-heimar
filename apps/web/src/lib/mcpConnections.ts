import { errorMessage, HubHttpError } from '../api';
import type { AgentNode, DomainName, McpServerConfig, SessionAgentMcpInfo } from '../types';

const WORK_BLOCKED_MCPS = new Set(['github', 'notebooklm-mcp']);

function mcpSlug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/** Matches the hub's isMcpAllowedInDomain guard for user MCP connections. */
export function isConnectionAllowedInDomain(conn: McpServerConfig, domain: DomainName): boolean {
  if (!conn.enabled) return false;
  if (domain !== 'WORK') return true;
  if ([conn.id, conn.name].some((key) => WORK_BLOCKED_MCPS.has(mcpSlug(key)))) {
    return false;
  }
  return Boolean(conn.workAllowed);
}

/** True when a hub error indicates a paired browser is required for an MCP change. */
export function isPairedBrowserError(err: unknown): boolean {
  if (err instanceof HubHttpError) {
    if (err.code === 'pairing_required') return true;
    if (
      (err.status === 401 || err.status === 403) &&
      /browser pairing|pair this browser/i.test(err.message)
    ) {
      return true;
    }
  }
  const msg = errorMessage(err);
  return /browser pairing|pair this browser/i.test(msg);
}

/**
 * Formats an MCP API error with a clear, actionable message when a paired browser
 * is required (either pairing is disabled on the hub or this browser is not paired).
 */
export function formatMcpError(err: unknown, context?: 'create' | 'skill' | 'session'): string {
  const msg = errorMessage(err);
  if (err instanceof HubHttpError) {
    if (err.code === 'pairing_required') {
      return 'Paired browser required: pair this browser with the hub before making MCP connection changes.';
    }
    if (err.status === 403 && /browser pairing/i.test(msg)) {
      return context === 'create'
        ? 'Paired browser required: MCP connections require browser pairing. Enable pairing on the hub and pair this browser, or create the session without MCP connections.'
        : 'Paired browser required: MCP changes require browser pairing. Enable pairing on the hub and pair this browser first.';
    }
  }
  if (/browser pairing|pair this browser/i.test(msg)) {
    return `Paired browser required: ${msg}`;
  }
  return msg;
}

/** Parses the hub's structured 409 error when a skill requires an unselected MCP connection. */
export function parseSkillMcpConfirmError(
  err: unknown
): { missing: string[]; requestIds: string[] } | null {
  if (!(err instanceof HubHttpError) || err.status !== 409 || err.code !== 'mcp_confirmation_required') {
    return null;
  }
  return {
    missing: err.missing ?? [],
    requestIds: err.requestIds ?? [],
  };
}

function parseStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  }
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
      }
    } catch {
      return [];
    }
  }
  return [];
}

export interface AgentMcpInfo {
  builtins: string[];
  grants: string[];
  warnings: string[];
  hasAny: boolean;
}

/** Extracts per-agent MCP built-ins, grants, and warnings when provided by the hub API. */
export function getAgentMcpInfo(agent: AgentNode, sessionAgent?: SessionAgentMcpInfo): AgentMcpInfo {
  const builtins = parseStringList(
    sessionAgent?.mcpBuiltins ?? agent.mcpBuiltins ?? agent.mcp_builtins ?? agent.mcp_builtins_json
  );
  const grants = parseStringList(
    sessionAgent?.mcpGrants ?? agent.mcpGrants ?? agent.mcp_grants
  );
  const warnings = [...parseStringList(
    sessionAgent?.mcpWarnings ?? agent.mcpWarnings ?? agent.mcp_warnings
  )];
  const isolationFlag = agent.mcpIsolationEnforced ?? agent.mcp_isolation_enforced;
  if (
    isolationFlag === false &&
    !warnings.some((w) => /MCP isolation not enforced/i.test(w))
  ) {
    warnings.push('MCP isolation not enforced');
  }
  return {
    builtins,
    grants,
    warnings,
    hasAny: builtins.length > 0 || grants.length > 0 || warnings.length > 0,
  };
}

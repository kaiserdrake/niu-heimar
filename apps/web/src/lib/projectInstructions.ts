import { hubFetch } from '../api';
import type { DomainName } from '../types';

export const INSTRUCTION_MARKERS = [
  '# Summary',
  '<!-- END_SUMMARY -->',
  '# Instructions',
  '<!-- END_INSTRUCTIONS -->',
] as const;

export const DEFAULT_INSTRUCTION_LIMITS: InstructionsLimits = {
  summary: 800,
  instructions: 2000,
  tier0: 300,
};

export interface InstructionsLimits {
  summary: number;
  instructions: number;
  tier0: number;
}

export interface InstructionsValidation {
  errors: string[];
  tokens: {
    summary: number;
    instructions: number;
  };
  overLimit: string[];
}

export interface InstructionsApproved {
  body: string;
  approvedAt: string;
}

export type InstructionsSource = 'devnotes' | 'vault' | 'none' | 'unknown';

export type InstructionsStatus =
  | 'ok'
  | 'ssh_unreachable'
  | 'ssh_read_error'
  | 'local_read_error'
  | 'export_error';

export interface ProjectInstructionsSnapshot {
  projectId: string;
  domain: DomainName;
  noteId: string | null;
  revision: string;
  canApprove: boolean;
  live: string | null;
  approved: InstructionsApproved | null;
  changed: boolean;
  template: string;
  limits: InstructionsLimits;
  validation: InstructionsValidation | null;
  status: InstructionsStatus;
  source: InstructionsSource;
  location?: 'session' | 'main';
  devnotes?: InstructionsValidation;
  warnings: string[];
  tier0Tokens: number;
}

export interface ClientMarkerStatus {
  marker: (typeof INSTRUCTION_MARKERS)[number];
  found: boolean;
  line: number;
}

export interface ClientInstructionsInspection extends InstructionsValidation {
  markers: ClientMarkerStatus[];
  hasCrlf: boolean;
}

const utf8Encoder = new TextEncoder();

/** Matches apps/hub/src/vault/memoryIndexer.ts estimateTokens(). */
export function estimateTokens(text: string): number {
  return Math.ceil(utf8Encoder.encode(text).length / 4);
}

/**
 * Mirrors apps/hub/src/projectInstructions.ts inspectInstructions() exactly,
 * including whole-line matching where trailing CR causes markers to fail.
 */
export function inspectInstructionsClient(
  text: string,
  limits: InstructionsLimits = DEFAULT_INSTRUCTION_LIMITS
): ClientInstructionsInspection {
  const hasCrlf = text.includes('\r');
  const lines = text.split('\n');
  const indices = INSTRUCTION_MARKERS.map((m) => lines.indexOf(m));
  const markers: ClientMarkerStatus[] = INSTRUCTION_MARKERS.map((marker, i) => ({
    marker,
    found: indices[i] >= 0,
    line: indices[i] >= 0 ? indices[i] + 1 : -1,
  }));

  const errors: string[] = [];
  for (const [i, marker] of INSTRUCTION_MARKERS.entries()) {
    if (indices[i] < 0) errors.push(`Missing ${marker}`);
  }
  const [start, end, second, last] = indices;
  if (!errors.length && !(start < end && end < second && second < last)) {
    errors.push('Headings or markers out of order');
  }
  if (start > 0 && lines.slice(0, start).some((l) => l.trim())) {
    errors.push('# Summary must come first');
  }

  const tokens = {
    summary: end < 0 ? 0 : estimateTokens(lines.slice(0, end).join('\n') + '\n'),
    instructions:
      second < 0 || last <= second
        ? 0
        : estimateTokens(lines.slice(second, last).join('\n') + '\n'),
  };

  const overLimit: string[] = [];
  if (tokens.summary > limits.summary) {
    overLimit.push(`Summary exceeds ${limits.summary.toLocaleString()} tokens`);
  }
  if (tokens.instructions > limits.instructions) {
    overLimit.push(`Instructions exceed ${limits.instructions.toLocaleString()} tokens`);
  }

  return { errors, tokens, overLimit, markers, hasCrlf };
}

function instructionsUrl(projectId: string, suffix = '', sessionId?: string): string {
  const base = `/api/projects/${encodeURIComponent(projectId)}/instructions${suffix}`;
  if (!sessionId) return base;
  return `${base}?sessionId=${encodeURIComponent(sessionId)}`;
}

export function fetchProjectInstructions(
  projectId: string,
  sessionId?: string,
  signal?: AbortSignal
): Promise<ProjectInstructionsSnapshot> {
  return hubFetch<ProjectInstructionsSnapshot>(instructionsUrl(projectId, '', sessionId), {
    signal,
    cache: 'no-store',
    credentials: 'same-origin',
  });
}

export function saveProjectInstructions(
  projectId: string,
  revision: string,
  body: string,
  sessionId?: string
): Promise<ProjectInstructionsSnapshot> {
  return hubFetch<ProjectInstructionsSnapshot>(instructionsUrl(projectId, '', sessionId), {
    method: 'PUT',
    credentials: 'same-origin',
    body: JSON.stringify({ revision, body }),
  });
}

export function approveProjectInstructions(
  projectId: string,
  revision: string,
  sessionId?: string
): Promise<ProjectInstructionsSnapshot> {
  return hubFetch<ProjectInstructionsSnapshot>(instructionsUrl(projectId, '/approve', sessionId), {
    method: 'POST',
    credentials: 'same-origin',
    body: JSON.stringify({ revision }),
  });
}

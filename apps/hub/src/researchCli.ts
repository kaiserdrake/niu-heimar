/** Research turns through a headless agent CLI. Each run gets an empty folder and as few tools as the CLI allows. */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildHcEnv } from './herdr.js';
import { formatTextAttachmentsBlock, loadMessageAttachments, ResearchHttpError, type ResearchProviderAdapter, type ResearchTurnInput, type ResearchTurnResult } from './researchProviders.js';
import { INTERNAL_PROMPT_MARKER } from './transcriptTailer.js';
import type { ResearchCitation } from './types.js';

// OpenCode is left out: it stopped responding when its tools were denied, and it must not run with them here.
// Codex is left out: its read-only sandbox can still read the whole disk.
export const RESEARCH_CLIS = ['claude', 'gemini-neon'] as const;
/** CLIs whose web search 9hub can turn on for a turn. */
const SEARCH_CLIS = new Set<string>(['claude', 'gemini-neon']);
/** Linux refuses a single argument above 128 KiB. */
const MAX_ARG_BYTES = 120_000;
const TIMEOUT_MS = 300_000;

/** The hub's environment without its secrets. The CLIs' own sign-in variables are kept. */
export function researchEnv(env: NodeJS.ProcessEnv = buildHcEnv()): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) =>
    /^(ANTHROPIC|CLAUDE)_/.test(name) || !/API_KEY|TOKEN|SECRET|PASSWORD|WEBHOOK/.test(name)));
}

export interface CliCommand { cmd: string; args: string[]; stdin?: string }

function buildPrompt(input: ResearchTurnInput, canSearch: boolean, maxBytes: number): string {
  const head = [
    INTERNAL_PROMPT_MARKER,
    'You are answering a research question. Do not read or change files and do not run commands.',
    canSearch
      ? 'Search the web when it helps, and cite sources as markdown links.'
      : 'Do not search the web; answer from your own knowledge.',
    input.systemPrompt.trim(),
    input.responseJsonSchema
      ? `Respond ONLY with valid JSON matching this schema:\n${JSON.stringify(input.responseJsonSchema)}`
      : '',
  ].filter(Boolean).join('\n\n');
  const turns = input.messages.map((message) => {
    const { texts, images } = loadMessageAttachments(message.attachments, input.attachments);
    if (images.length) {
      throw new ResearchHttpError(`"${images[0].name}" cannot be read by a CLI provider. Use an HTTP provider for images.`, 400);
    }
    return `### ${message.role}\n${message.content}${formatTextAttachmentsBlock(texts)}`;
  });
  const render = () => [head, ...turns].join('\n\n');
  // The oldest turns go first when the prompt is too long.
  while (turns.length > 1 && Buffer.byteLength(render()) > maxBytes) turns.shift();
  if (Buffer.byteLength(render()) > maxBytes) {
    throw new ResearchHttpError('The question is too long for this CLI provider.', 400);
  }
  return render();
}

export function buildResearchCommand(input: ResearchTurnInput): CliCommand {
  const id = input.provider.id;
  const canSearch = input.grounding && SEARCH_CLIS.has(id);
  const model = input.model && input.model !== 'default' && input.model !== 'auto' ? input.model : '';
  // claude reads the prompt from stdin, so only agy has the argument limit.
  const prompt = buildPrompt(input, canSearch, id === 'claude' ? 1_000_000 : MAX_ARG_BYTES);
  switch (id) {
    case 'claude':
      return {
        cmd: 'claude',
        args: ['-p', '--output-format', 'text', '--restricted', '--strict-mcp-config', '--no-session-persistence',
          '--permission-mode', 'dontAsk', '--tools', canSearch ? 'WebSearch,WebFetch' : '',
          ...(canSearch ? ['--allowedTools', 'WebSearch,WebFetch'] : []),
          ...(model ? ['--model', model] : [])],
        stdin: prompt,
      };
    case 'gemini-neon':
      return {
        cmd: 'agy',
        args: ['-p', prompt, '--output-format', 'text', '--disable-slash-commands', '--sandbox',
          ...(model ? ['--model', model] : [])],
      };
    default:
      throw new ResearchHttpError(`Provider "${id}" cannot be used for Research.`, 400);
  }
}

function run({ cmd, args, stdin }: CliCommand, cwd: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env: researchEnv(), timeout: TIMEOUT_MS, signal });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);
    child.on('error', reject);
    child.on('close', (code) => {
      // eslint-disable-next-line no-control-regex
      const clean = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, '').trim();
      if (code === 0 && clean(stdout)) return resolve(clean(stdout));
      // The end of the output says what went wrong; 429 and 502 let the fallback provider run.
      const detail = clean(stderr || stdout).slice(-400) || (code === null ? 'timed out' : `exit ${code}`);
      const limited = /quota|rate.?limit|usage limit|\b429\b/i.test(detail);
      reject(new ResearchHttpError(`${path.basename(cmd)} failed: ${detail}`, limited ? 429 : 502));
    });
  });
}

function linkCitations(text: string): ResearchCitation[] {
  const found = new Map<string, ResearchCitation>();
  for (const [, title, url] of text.matchAll(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g)) {
    if (!found.has(url) && URL.canParse(url)) found.set(url, { title, url, domain: new URL(url).hostname.replace(/^www\./, '') });
  }
  return [...found.values()];
}

export class CliResearchAdapter implements ResearchProviderAdapter {
  readonly transport = 'cli' as const;
  readonly supportsNativeGrounding: boolean;

  constructor(providerId: string) {
    this.supportsNativeGrounding = SEARCH_CLIS.has(providerId);
  }

  async runTurn(input: ResearchTurnInput): Promise<ResearchTurnResult> {
    const startedAt = Date.now();
    const command = buildResearchCommand(input);
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'niu-research-'));
    try {
      const text = await run(command, cwd, input.signal);
      input.onDelta?.(text);
      const citations = linkCitations(text);
      return {
        text,
        citations,
        searchQueries: [],
        groundingUsed: citations.length > 0 && input.grounding,
        // The CLIs print no token counts in text mode.
        tokensIn: Math.ceil((command.stdin ?? command.args.join(' ')).length / 4),
        tokensOut: Math.ceil(text.length / 4),
        durationMs: Date.now() - startedAt,
      };
    } finally {
      await fs.rm(cwd, { recursive: true, force: true });
    }
  }
}

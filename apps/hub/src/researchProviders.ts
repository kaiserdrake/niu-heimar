import fs from 'node:fs';
import { AttachmentStore } from './attachments.js';
import { redactSecrets } from './guard.js';
import type {
  ChatAttachment,
  ProviderConfig,
  ProviderTransport,
  ResearchCitation,
} from './types.js';

export type { ResearchCitation };

export interface ResearchTurnMessage {
  role: 'user' | 'assistant';
  content: string;
  attachments?: ChatAttachment[];
}

export interface ResearchTurnInput {
  provider: ProviderConfig;
  model: string;
  apiKey: string;
  systemPrompt: string;
  messages: ResearchTurnMessage[];
  grounding: boolean;
  responseJsonSchema?: Record<string, unknown>;
  attachments?: AttachmentStore;
  signal?: AbortSignal;
  onDelta?: (chunk: string) => void;
}

export interface ResearchTurnResult {
  text: string;
  citations: ResearchCitation[];
  searchQueries: string[];
  groundingUsed: boolean;
  tokensIn: number;
  tokensOut: number;
  durationMs: number;
}

export interface ResearchProviderAdapter {
  readonly transport: Exclude<ProviderTransport, 'cli'>;
  readonly supportsNativeGrounding: boolean;
  runTurn(input: ResearchTurnInput): Promise<ResearchTurnResult>;
}

/**
 * Pluggable web search hook for Phase 2 fallback on non-grounded models
 * (e.g. Ollama or standard OpenAI-compatible endpoints via Tavily, Brave, or SearXNG).
 */
export interface WebSearchProvider {
  id: string;
  search(
    query: string,
    opts: { sinceDate?: string; maxResults?: number; signal?: AbortSignal },
  ): Promise<ResearchCitation[]>;
}

export class ResearchHttpError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ResearchHttpError';
    this.status = status;
    this.retryable = status === 429 || status >= 500;
  }
}

const MAX_TEXT_ATTACHMENT_BYTES = 128 * 1024;
const MAX_IMAGE_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_ERROR_BODY_CHARS = 500;

export function sanitizeResearchError(raw: string, apiKey: string): string {
  return redactSecrets(apiKey ? raw.split(apiKey).join('[REDACTED]') : raw);
}

function sanitizeErrorBody(raw: string, apiKey: string): string {
  return sanitizeResearchError(raw, apiKey).replace(/\s+/g, ' ').trim().slice(0, MAX_ERROR_BODY_CHARS);
}

function extractDomain(rawUrl: string): string | undefined {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '');
  } catch {
    return undefined;
  }
}

function isTextMime(mimeType: string): boolean {
  const lower = mimeType.toLowerCase();
  return (
    lower.startsWith('text/') ||
    lower.includes('json') ||
    lower.includes('xml') ||
    lower.includes('javascript') ||
    lower.includes('typescript') ||
    lower.includes('python') ||
    lower.includes('csv') ||
    lower.includes('markdown')
  );
}

interface ResolvedAttachmentData {
  images: Array<{ name: string; mimeType: string; base64: string }>;
  texts: Array<{ name: string; mimeType: string; content: string }>;
}

function loadMessageAttachments(
  attachments: ChatAttachment[] | undefined,
  store: AttachmentStore | undefined,
): ResolvedAttachmentData {
  const result: ResolvedAttachmentData = { images: [], texts: [] };
  if (!attachments || attachments.length === 0 || !store) return result;

  for (const att of attachments) {
    if (!att || typeof att.id !== 'string' || typeof att.name !== 'string') continue;
    const resolved = store.resolveFile(att.id, att.name);
    if (!resolved) continue;
    try {
      const stat = fs.statSync(resolved.filePath);
      const mimeType = (att.mimeType || resolved.mimeType || 'application/octet-stream').split(';')[0].trim();
      if (att.isImage || mimeType.startsWith('image/')) {
        if (stat.size <= MAX_IMAGE_ATTACHMENT_BYTES) {
          const base64 = fs.readFileSync(resolved.filePath).toString('base64');
          result.images.push({ name: att.name, mimeType, base64 });
        }
      } else if (isTextMime(mimeType)) {
        const fd = fs.openSync(resolved.filePath, 'r');
        try {
          const len = Math.min(stat.size, MAX_TEXT_ATTACHMENT_BYTES);
          const buf = Buffer.alloc(len);
          fs.readSync(fd, buf, 0, len, 0);
          const suffix = stat.size > MAX_TEXT_ATTACHMENT_BYTES ? '\n...[truncated]' : '';
          result.texts.push({ name: att.name, mimeType, content: buf.toString('utf8') + suffix });
        } finally {
          fs.closeSync(fd);
        }
      }
    } catch {
      // Skip unreadable attachment rather than aborting the whole turn
    }
  }
  return result;
}

function formatTextAttachmentsBlock(texts: ResolvedAttachmentData['texts']): string {
  if (texts.length === 0) return '';
  return texts
    .map((t) => `\n\n[Attached file: ${t.name} (${t.mimeType})]\n\`\`\`\n${t.content}\n\`\`\``)
    .join('');
}

function dedupeCitations(list: ResearchCitation[]): ResearchCitation[] {
  const seen = new Set<string>();
  const out: ResearchCitation[] = [];
  for (const item of list) {
    const url = (item.url || '').trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({
      title: (item.title || extractDomain(url) || url).trim(),
      url,
      domain: item.domain || extractDomain(url),
      snippet: item.snippet,
      publishedAt: item.publishedAt,
    });
  }
  return out;
}

async function readSseStream(
  body: ReadableStream<Uint8Array>,
  onData: (data: string) => void,
  signal?: AbortSignal,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const abortHandler = () => {
    reader.cancel().catch(() => {});
  };
  signal?.addEventListener('abort', abortHandler, { once: true });

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith(':')) continue;
        if (line.startsWith('data:')) {
          const payload = line.slice(5).trim();
          if (payload) onData(payload);
        }
      }
    }
    const tail = buffer.trim();
    if (tail.startsWith('data:')) {
      const payload = tail.slice(5).trim();
      if (payload) onData(payload);
    }
  } finally {
    signal?.removeEventListener('abort', abortHandler);
    reader.releaseLock();
  }
}

async function readNdjsonStream(
  body: ReadableStream<Uint8Array>,
  onLine: (line: string) => void,
  signal?: AbortSignal,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const abortHandler = () => {
    reader.cancel().catch(() => {});
  };
  signal?.addEventListener('abort', abortHandler, { once: true });

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (line) onLine(line);
      }
    }
    const tail = buffer.trim();
    if (tail) onLine(tail);
  } finally {
    signal?.removeEventListener('abort', abortHandler);
    reader.releaseLock();
  }
}

export class GeminiApiAdapter implements ResearchProviderAdapter {
  readonly transport = 'gemini-http' as const;
  readonly supportsNativeGrounding = true;

  async runTurn(input: ResearchTurnInput): Promise<ResearchTurnResult> {
    const startedAt = Date.now();
    const baseUrl = (input.provider.baseUrl || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
    const model = encodeURIComponent(input.model.replace(/^models\//, ''));
    const useStreaming = Boolean(input.onDelta) || !input.responseJsonSchema;
    const url = useStreaming
      ? `${baseUrl}/v1beta/models/${model}:streamGenerateContent?alt=sse`
      : `${baseUrl}/v1beta/models/${model}:generateContent`;

    if (!input.apiKey) {
      throw new ResearchHttpError('Google Gemini API key is not configured.', 401);
    }

    const contents = input.messages.map((msg) => {
      const resolved = loadMessageAttachments(msg.attachments, input.attachments);
      const parts: Array<Record<string, unknown>> = [];
      const textContent = msg.content + formatTextAttachmentsBlock(resolved.texts);
      if (textContent.trim()) {
        parts.push({ text: textContent });
      }
      for (const img of resolved.images) {
        parts.push({
          inlineData: {
            mimeType: img.mimeType,
            data: img.base64,
          },
        });
      }
      if (parts.length === 0) {
        parts.push({ text: ' ' });
      }
      return {
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts,
      };
    });

    const systemParts: string[] = [];
    if (input.systemPrompt.trim()) systemParts.push(input.systemPrompt.trim());
    // Note: Gemini API can reject combining tools: [{ google_search: {} }] with responseMimeType: 'application/json'.
    // When both grounding and responseJsonSchema are requested, instruct strict JSON in systemInstruction
    // and rely on structured JSON extraction in ResearchService.
    const canUseNativeJsonSchema = Boolean(input.responseJsonSchema) && !input.grounding;
    if (input.responseJsonSchema && !canUseNativeJsonSchema) {
      systemParts.push(
        `You MUST respond with a single valid JSON object matching this schema (wrap in \`\`\`json ... \`\`\` or raw JSON only, no extra prose):\n${JSON.stringify(input.responseJsonSchema)}`,
      );
    }

    const body: Record<string, unknown> = { contents };
    if (systemParts.length > 0) {
      body.systemInstruction = { parts: [{ text: systemParts.join('\n\n') }] };
    }
    if (input.grounding) {
      body.tools = [{ google_search: {} }];
    }
    if (canUseNativeJsonSchema) {
      body.generationConfig = {
        responseMimeType: 'application/json',
        responseSchema: input.responseJsonSchema,
      };
    }

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': input.apiKey,
      },
      body: JSON.stringify(body),
      signal: input.signal,
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new ResearchHttpError(
        `Gemini API error (HTTP ${res.status}): ${sanitizeErrorBody(errBody.trim() || res.statusText, input.apiKey)}`,
        res.status,
      );
    }

    let fullText = '';
    const citations: ResearchCitation[] = [];
    const searchQueries = new Set<string>();
    let tokensIn = 0;
    let tokensOut = 0;

    const processChunk = (parsed: Record<string, unknown>) => {
      const candidates = Array.isArray(parsed.candidates) ? parsed.candidates : [];
      for (const cand of candidates) {
        if (!cand || typeof cand !== 'object') continue;
        const c = cand as Record<string, unknown>;
        const content = c.content as { parts?: Array<{ text?: string }> } | undefined;
        if (content && Array.isArray(content.parts)) {
          for (const part of content.parts) {
            if (typeof part?.text === 'string' && part.text.length > 0) {
              fullText += part.text;
              input.onDelta?.(part.text);
            }
          }
        }
        const gm = c.groundingMetadata as
          | {
              webSearchQueries?: unknown[];
              groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
            }
          | undefined;
        if (gm) {
          if (Array.isArray(gm.webSearchQueries)) {
            for (const q of gm.webSearchQueries) {
              if (typeof q === 'string' && q.trim()) searchQueries.add(q.trim());
            }
          }
          if (Array.isArray(gm.groundingChunks)) {
            for (const chunk of gm.groundingChunks) {
              const uri = chunk?.web?.uri;
              if (typeof uri === 'string' && uri.trim()) {
                citations.push({
                  title: (chunk.web?.title || '').trim() || extractDomain(uri) || uri,
                  url: uri.trim(),
                  domain: extractDomain(uri.trim()),
                });
              }
            }
          }
        }
      }

      const usage = parsed.usageMetadata as
        | { promptTokenCount?: number; candidatesTokenCount?: number }
        | undefined;
      if (usage) {
        if (typeof usage.promptTokenCount === 'number') tokensIn = usage.promptTokenCount;
        if (typeof usage.candidatesTokenCount === 'number') tokensOut = usage.candidatesTokenCount;
      }
    };

    if (res.body && (useStreaming || res.headers.get('content-type')?.includes('text/event-stream'))) {
      await readSseStream(
        res.body,
        (data) => {
          if (data === '[DONE]') return;
          try {
            const parsed = JSON.parse(data) as Record<string, unknown>;
            processChunk(parsed);
          } catch {
            // Ignore partial/non-JSON SSE frames
          }
        },
        input.signal,
      );
    } else {
      const parsed = (await res.json()) as Record<string, unknown>;
      processChunk(parsed);
    }

    const deduped = dedupeCitations(citations);
    return {
      text: fullText,
      citations: deduped,
      searchQueries: [...searchQueries],
      groundingUsed: input.grounding && (deduped.length > 0 || searchQueries.size > 0),
      tokensIn,
      tokensOut,
      durationMs: Date.now() - startedAt,
    };
  }
}

export class OllamaHttpAdapter implements ResearchProviderAdapter {
  readonly transport = 'ollama-http' as const;
  readonly supportsNativeGrounding = false;

  async runTurn(input: ResearchTurnInput): Promise<ResearchTurnResult> {
    const startedAt = Date.now();
    const baseUrl = (input.provider.baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    const url = `${baseUrl}/api/chat`;

    const messages: Array<Record<string, unknown>> = [];
    const systemParts: string[] = [];
    if (input.systemPrompt.trim()) systemParts.push(input.systemPrompt.trim());
    if (input.responseJsonSchema) {
      systemParts.push(
        `Respond ONLY with valid JSON matching this schema:\n${JSON.stringify(input.responseJsonSchema)}`,
      );
    }
    if (systemParts.length > 0) {
      messages.push({ role: 'system', content: systemParts.join('\n\n') });
    }

    for (const msg of input.messages) {
      const resolved = loadMessageAttachments(msg.attachments, input.attachments);
      const entry: Record<string, unknown> = {
        role: msg.role,
        content: msg.content + formatTextAttachmentsBlock(resolved.texts),
      };
      if (resolved.images.length > 0) {
        entry.images = resolved.images.map((i) => i.base64);
      }
      messages.push(entry);
    }

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (input.apiKey) {
      headers.Authorization = `Bearer ${input.apiKey}`;
    }

    const useStreaming = Boolean(input.onDelta) || !input.responseJsonSchema;
    const body: Record<string, unknown> = {
      model: input.model,
      messages,
      stream: useStreaming,
    };
    if (input.responseJsonSchema) {
      body.format = 'json';
    }

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: input.signal,
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new ResearchHttpError(
        `Ollama API error (HTTP ${res.status}): ${sanitizeErrorBody(errBody.trim() || res.statusText, input.apiKey)}`,
        res.status,
      );
    }

    let fullText = '';
    let tokensIn = 0;
    let tokensOut = 0;

    const handleFrame = (parsed: Record<string, unknown>) => {
      const msg = parsed.message as { content?: string } | undefined;
      if (typeof msg?.content === 'string' && msg.content.length > 0) {
        fullText += msg.content;
        input.onDelta?.(msg.content);
      }
      if (typeof parsed.prompt_eval_count === 'number') tokensIn = parsed.prompt_eval_count;
      if (typeof parsed.eval_count === 'number') tokensOut = parsed.eval_count;
    };

    if (useStreaming && res.body) {
      await readNdjsonStream(
        res.body,
        (line) => {
          try {
            handleFrame(JSON.parse(line) as Record<string, unknown>);
          } catch {
            // Ignore malformed NDJSON lines
          }
        },
        input.signal,
      );
    } else {
      handleFrame((await res.json()) as Record<string, unknown>);
    }

    return {
      text: fullText,
      citations: [],
      searchQueries: [],
      groundingUsed: false,
      tokensIn,
      tokensOut,
      durationMs: Date.now() - startedAt,
    };
  }
}

export class OpenAiHttpAdapter implements ResearchProviderAdapter {
  readonly transport = 'openai-http' as const;
  readonly supportsNativeGrounding = false;

  async runTurn(input: ResearchTurnInput): Promise<ResearchTurnResult> {
    const startedAt = Date.now();
    const baseUrl = (input.provider.baseUrl || '').replace(/\/+$/, '');
    if (!baseUrl) {
      throw new ResearchHttpError(`Provider "${input.provider.id}" is missing baseUrl.`, 400);
    }
    const url = baseUrl.endsWith('/v1')
      ? `${baseUrl}/chat/completions`
      : `${baseUrl}/v1/chat/completions`;

    const messages: Array<Record<string, unknown>> = [];
    const systemParts: string[] = [];
    if (input.systemPrompt.trim()) systemParts.push(input.systemPrompt.trim());
    if (input.responseJsonSchema) {
      systemParts.push(
        `Respond ONLY with valid JSON matching this schema:\n${JSON.stringify(input.responseJsonSchema)}`,
      );
    }
    if (systemParts.length > 0) {
      messages.push({ role: 'system', content: systemParts.join('\n\n') });
    }

    for (const msg of input.messages) {
      const resolved = loadMessageAttachments(msg.attachments, input.attachments);
      const textContent = msg.content + formatTextAttachmentsBlock(resolved.texts);
      if (resolved.images.length > 0) {
        const contentParts: Array<Record<string, unknown>> = [];
        if (textContent.trim()) {
          contentParts.push({ type: 'text', text: textContent });
        }
        for (const img of resolved.images) {
          contentParts.push({
            type: 'image_url',
            image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
          });
        }
        messages.push({ role: msg.role, content: contentParts });
      } else {
        messages.push({ role: msg.role, content: textContent });
      }
    }

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (input.apiKey) {
      headers.Authorization = `Bearer ${input.apiKey}`;
    }

    const useStreaming = Boolean(input.onDelta) || !input.responseJsonSchema;
    const body: Record<string, unknown> = {
      model: input.model,
      messages,
      stream: useStreaming,
    };
    if (input.responseJsonSchema) {
      body.response_format = { type: 'json_object' };
    }

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: input.signal,
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new ResearchHttpError(
        `${input.provider.name || input.provider.id} API error (HTTP ${res.status}): ${sanitizeErrorBody(errBody.trim() || res.statusText, input.apiKey)}`,
        res.status,
      );
    }

    let fullText = '';
    const citations: ResearchCitation[] = [];
    let tokensIn = 0;
    let tokensOut = 0;

    const extractCitations = (raw: unknown) => {
      if (!Array.isArray(raw)) return;
      for (const item of raw) {
        if (typeof item === 'string' && item.trim()) {
          const uri = item.trim();
          citations.push({ title: extractDomain(uri) || uri, url: uri, domain: extractDomain(uri) });
        } else if (item && typeof item === 'object') {
          const obj = item as { url?: unknown; uri?: unknown; title?: unknown; snippet?: unknown };
          const uri = typeof obj.url === 'string' ? obj.url : typeof obj.uri === 'string' ? obj.uri : '';
          if (uri.trim()) {
            citations.push({
              title: typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : extractDomain(uri) || uri,
              url: uri.trim(),
              domain: extractDomain(uri.trim()),
              snippet: typeof obj.snippet === 'string' ? obj.snippet : undefined,
            });
          }
        }
      }
    };

    const handleFrame = (parsed: Record<string, unknown>) => {
      const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
      for (const choice of choices) {
        if (!choice || typeof choice !== 'object') continue;
        const c = choice as { delta?: { content?: string }; message?: { content?: string } };
        const chunk = c.delta?.content ?? c.message?.content;
        if (typeof chunk === 'string' && chunk.length > 0) {
          fullText += chunk;
          input.onDelta?.(chunk);
        }
      }
      extractCitations(parsed.citations);
      const usage = parsed.usage as { prompt_tokens?: number; completion_tokens?: number } | undefined;
      if (usage) {
        if (typeof usage.prompt_tokens === 'number') tokensIn = usage.prompt_tokens;
        if (typeof usage.completion_tokens === 'number') tokensOut = usage.completion_tokens;
      }
    };

    if (useStreaming && res.body) {
      await readSseStream(
        res.body,
        (data) => {
          if (data === '[DONE]') return;
          try {
            handleFrame(JSON.parse(data) as Record<string, unknown>);
          } catch {
            // Ignore non-JSON SSE frames
          }
        },
        input.signal,
      );
    } else {
      handleFrame((await res.json()) as Record<string, unknown>);
    }

    const deduped = dedupeCitations(citations);
    return {
      text: fullText,
      citations: deduped,
      searchQueries: [],
      groundingUsed: deduped.length > 0,
      tokensIn,
      tokensOut,
      durationMs: Date.now() - startedAt,
    };
  }
}

const ADAPTERS: Record<Exclude<ProviderTransport, 'cli'>, ResearchProviderAdapter> = {
  'gemini-http': new GeminiApiAdapter(),
  'ollama-http': new OllamaHttpAdapter(),
  'openai-http': new OpenAiHttpAdapter(),
};

export function getResearchProviderAdapter(transport: ProviderTransport): ResearchProviderAdapter | null {
  if (transport === 'cli') return null;
  return ADAPTERS[transport] ?? null;
}

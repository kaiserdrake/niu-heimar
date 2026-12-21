/** Joins an OpenAI-compatible endpoint path to a base URL given with or without `/v1`. */
export function openAiUrl(baseUrl: string, endpoint: 'models' | 'chat/completions' | 'embeddings'): string {
  const base = baseUrl.replace(/\/+$/, '');
  return `${base.endsWith('/v1') ? base : `${base}/v1`}/${endpoint}`;
}

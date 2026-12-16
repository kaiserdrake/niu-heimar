// Only use fixed, public messages here. Native JSON and process errors may echo private input.
export class CuratorError extends Error {
  override name = 'CuratorError';
}

export function curatorJson(raw: string): unknown {
  const text = raw.trim();
  const fenced = /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```$/i.exec(text);
  try {
    return JSON.parse(fenced?.[1] ?? text);
  } catch {
    throw new CuratorError('Output is not valid JSON');
  }
}

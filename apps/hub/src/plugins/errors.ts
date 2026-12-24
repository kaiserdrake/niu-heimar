/** A refusal the Plugins page can show. `code` is stable; `message` is for the user. */
export class PluginError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: string[],
  ) {
    super(message);
    this.name = 'PluginError';
  }
}

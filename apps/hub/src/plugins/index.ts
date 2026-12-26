import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { refuseFramedApi, registerPluginAssets } from './assets.js';
import { registerPluginApi } from './routes.js';
import { PluginStore, type StoreOptions } from './store.js';

export { appPageCsp, hubCors, redactAssetToken } from './assets.js';
export { ASSET_PREFIX } from './store.js';

export function registerInstalledPlugins(app: FastifyInstance, options: StoreOptions) {
  const store = new PluginStore({ ...options, stateDir: path.resolve(options.stateDir) });
  refuseFramedApi(app);
  registerPluginApi(app, store);
  registerPluginAssets(app, store);
  return store;
}

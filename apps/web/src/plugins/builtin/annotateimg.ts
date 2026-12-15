import entry from '../../../../../vendor/annotateimg/src/index';
import lock from '../../../../../vendor/annotateimg.lock.json';

const { repository, commit, version } = lock;
export const source = { repository, commit, version };
// tsx treats the snapshot outside the web workspace as CommonJS.
const plugin = 'default' in entry ? entry.default as typeof entry : entry;
export default { ...plugin, source, sourceRevision: commit };

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

export async function selfUpdateStatus(cwd: string) {
  const deadline = Date.now() + 3500;
  async function git(...args: string[]) {
    const timeout = deadline - Date.now();
    if (timeout <= 0) throw new Error('Git check timed out');
    const { stdout } = await run('git', args, {
      cwd, timeout, env: {
        ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0',
        GIT_NO_LAZY_FETCH: '1', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=2',
      },
    });
    return stdout.trim();
  }
  try {
    const ref = await git('symbolic-ref', '-q', 'HEAD');
    const [remote, branch] = (await git('for-each-ref', '--count=1',
      '--format=%(upstream:remotename)%00%(upstream:remoteref)', ref)).split('\0');
    if (!remote || !branch) return { selfUpdateAvailable: null };
    const line = (await git('ls-remote', '--refs', '--', remote, branch))
      .split('\n').find(row => row.endsWith('\t' + branch));
    const tip = line?.split('\t')[0];
    if (!tip || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tip)) return { selfUpdateAvailable: null };

    // An unseen tip means new commits, but without fetching we cannot prove fast-forwardability.
    const known = await git('rev-parse', '--verify', '--quiet', tip + '^{commit}').catch(err => {
      if (err.code !== 1) throw err;
      return '';
    });
    if (known) {
      const base = await git('merge-base', 'HEAD', tip).catch(err => {
        if (err.code !== 1) throw err;
        return '';
      });
      if (base !== await git('rev-parse', 'HEAD') || base === tip) return { selfUpdateAvailable: false };
    }
    return { selfUpdateAvailable: true, checkoutDirty: Boolean(await git('status', '--porcelain')) };
  } catch {
    return { selfUpdateAvailable: null };
  }
}

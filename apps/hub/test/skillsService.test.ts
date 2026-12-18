import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { HubDatabase } from '../src/db.js';
import { withPickedSkill } from '../src/herdr.js';
import { parseSkillMarkdown } from '../src/skills/format.js';
import { SkillHttpError, SkillsService } from '../src/skills/service.js';
import type { McpServerConfig, SkillRecord } from '../src/types.js';

function createTestEnv(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'niu-skills-svc-'));
  const bareRepo = path.join(root, 'remote.git');
  const localClone = path.join(root, 'local-clone');
  const configDir = path.join(root, 'config');
  const stateDir = path.join(root, 'state');

  fs.mkdirSync(configDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  execFileSync('git', ['init', '--bare', bareRepo], { stdio: 'ignore' });

  const prevAllowLocal = process.env.NIU_SKILLS_ALLOW_LOCAL_REMOTE;
  const prevDisableRemote = process.env.NIU_SKILLS_DISABLE_REMOTE;
  process.env.NIU_SKILLS_ALLOW_LOCAL_REMOTE = '1';
  delete process.env.NIU_SKILLS_DISABLE_REMOTE;

  fs.writeFileSync(
    path.join(configDir, 'skills.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        repoUrl: bareRepo,
        branch: 'main',
        localPath: localClone,
        autoSyncOnStartup: true,
        autoPushOnEdit: true,
        metricsSync: {
          enabled: true,
          eodLocalTime: '23:55',
          catchUpOnStartup: true,
        },
        gitAuthor: {
          name: 'Test Hub',
          email: 'test@local',
        },
      },
      null,
      2
    )
  );

  fs.writeFileSync(
    path.join(configDir, 'workspaces.json'),
    JSON.stringify({
      machines: [{ id: 'test-box', type: 'local' }],
    })
  );

  const db = new HubDatabase(stateDir);
  const mcpServers: McpServerConfig[] = [
    {
      id: 'herdr-core',
      name: 'herdr-core',
      transport: 'stdio',
      domains: ['WORK', 'PERSONAL', 'EXTRAS'],
      workAllowed: true,
      enabled: true,
    },
    {
      id: 'github',
      name: 'github',
      transport: 'stdio',
      domains: ['PERSONAL'],
      workAllowed: false,
      enabled: true,
    },
    {
      id: 'notebooklm-mcp',
      name: 'notebooklm-mcp',
      transport: 'stdio',
      domains: ['PERSONAL'],
      workAllowed: false,
      enabled: true,
    },
    {
      id: 'personal-only',
      name: 'personal-only',
      transport: 'stdio',
      domains: ['PERSONAL'],
      workAllowed: false,
      enabled: true,
    },
  ];

  const service = new SkillsService({
    db,
    configDir,
    getMcpConfigs: () => mcpServers,
  });

  t.after(() => {
    service.stop();
    db.db.close();
    if (prevAllowLocal === undefined) {
      delete process.env.NIU_SKILLS_ALLOW_LOCAL_REMOTE;
    } else {
      process.env.NIU_SKILLS_ALLOW_LOCAL_REMOTE = prevAllowLocal;
    }
    if (prevDisableRemote !== undefined) {
      process.env.NIU_SKILLS_DISABLE_REMOTE = prevDisableRemote;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  return { root, bareRepo, localClone, configDir, stateDir, db, service, mcpServers };
}

test('empty-repo bootstrap seeds 4 starter skills and pushes to bare remote', async (t) => {
  const env = createTestEnv(t);

  const { skills, sync } = await env.service.syncNow();
  assert.equal(sync.state, 'synced');
  assert.ok(sync.headSha);

  const slugs = skills.map((s) => s.slug).sort();
  assert.deepEqual(slugs, ['/develop', '/dual-review', '/git-stage', '/ui-audit']);

  // Verify bare remote received the bootstrap commit with all 4 SKILL.md files
  const tree = execFileSync('git', ['--git-dir', env.bareRepo, 'ls-tree', '-r', '--name-only', 'main'], {
    encoding: 'utf8',
  });
  for (const dir of ['develop', 'dual-review', 'git-stage', 'ui-audit']) {
    assert.match(tree, new RegExp(`^skills/${dir}/SKILL\\.md$`, 'm'));
  }
});

test('create, edit, SemVer auto-bump (minor, patch, no-op), and delete auto-commit and push', async (t) => {
  const env = createTestEnv(t);
  await env.service.syncNow();

  // Create
  const created = await env.service.createSkill({
    slug: '/release-check',
    name: 'Release Check',
    description: 'Initial description',
    role: 'reviewer',
    domains: ['WORK', 'PERSONAL'],
    requiredMcps: ['herdr-core'],
    promptTemplate: 'Run release verification checklist.',
  });
  assert.equal(created.skill.slug, '/release-check');
  assert.equal(created.skill.version, '1.0.0');
  assert.equal(created.sync.state, 'synced');

  const skillFile = path.join(env.localClone, 'skills/release-check/SKILL.md');
  assert.ok(fs.existsSync(skillFile));

  // Metadata-only edit -> patch bump (1.0.0 -> 1.0.1)
  const patched = await env.service.updateSkill('/release-check', {
    description: 'Updated metadata description',
  });
  assert.equal(patched.unchanged, false);
  assert.equal(patched.skill.version, '1.0.1');

  // Behavioral edit (promptTemplate) -> minor bump (1.0.1 -> 1.1.0)
  const minored = await env.service.updateSkill('/release-check', {
    promptTemplate: 'Run release verification checklist and verify changelog.',
  });
  assert.equal(minored.unchanged, false);
  assert.equal(minored.skill.version, '1.1.0');

  // No-op edit -> unchanged: true, version stays 1.1.0
  const noop = await env.service.updateSkill('/release-check', {
    promptTemplate: 'Run release verification checklist and verify changelog.',
  });
  assert.equal(noop.unchanged, true);
  assert.equal(noop.skill.version, '1.1.0');

  // Delete -> removes from git, bare remote, and SQLite cache
  const deleted = await env.service.deleteSkill('/release-check');
  assert.equal(deleted.deleted, true);
  assert.equal(deleted.sync.state, 'synced');
  assert.equal(fs.existsSync(skillFile), false);
  assert.equal(env.db.getSkillBySlug('/release-check'), undefined);

  const remoteTree = execFileSync('git', ['--git-dir', env.bareRepo, 'ls-tree', '-r', '--name-only', 'main'], {
    encoding: 'utf8',
  });
  assert.doesNotMatch(remoteTree, /skills\/release-check\/SKILL\.md/);
});

test('EOD metrics flush writes metrics/<machineId>.json without bumping SKILL.md version', async (t) => {
  const env = createTestEnv(t);
  await env.service.syncNow();

  const skillFile = path.join(env.localClone, 'skills/develop/SKILL.md');
  const beforeVersion = parseSkillMarkdown(fs.readFileSync(skillFile, 'utf8'), 'develop').version;

  env.service.recordRun('/develop', true);
  env.service.recordRun('/develop', false);

  const flushed = await env.service.flushMetrics({ reason: 'eod' });
  assert.equal(flushed.flushed, true);
  assert.equal(flushed.pendingRuns, 0);

  const afterVersion = parseSkillMarkdown(fs.readFileSync(skillFile, 'utf8'), 'develop').version;
  assert.equal(afterVersion, beforeVersion);

  const metricsPath = path.join(env.localClone, 'metrics/test-box.json');
  assert.ok(fs.existsSync(metricsPath));
  const metrics = JSON.parse(fs.readFileSync(metricsPath, 'utf8')) as {
    machineId: string;
    skills: Record<string, { runs: number; successes: number; lastUsedAt: string | null }>;
  };
  assert.equal(metrics.machineId, 'test-box');
  assert.equal(metrics.skills['/develop']?.runs, 2);
  assert.equal(metrics.skills['/develop']?.successes, 1);
  assert.ok(metrics.skills['/develop']?.lastUsedAt);
});

test('WORK domain guard rejects blocked MCPs and unverified skills', async (t) => {
  const env = createTestEnv(t);
  await env.service.syncNow();

  // SkillsService.createSkill rejects WORK + github MCP
  await assert.rejects(
    () =>
      env.service.createSkill({
        slug: '/bad-work-skill',
        name: 'Bad Work Skill',
        role: 'implementer',
        domains: ['WORK'],
        requiredMcps: ['github'],
        promptTemplate: 'Do something with github.',
      }),
    (err: unknown) => err instanceof SkillHttpError && err.statusCode === 422
  );

  // withPickedSkill rejects unverified skill in WORK
  const baseSkill: SkillRecord = {
    id: 'skill-work-test',
    slug: '/work-test',
    name: 'Work Test',
    version: '1.0.0',
    source: 'git',
    role: 'implementer',
    domains_json: JSON.stringify(['WORK', 'PERSONAL']),
    required_mcps_json: JSON.stringify(['herdr-core']),
    prompt_template: 'Execute safely.',
    verified: 1,
    review_score: '100/100',
    review_notes: 'ok',
    runs_count: 0,
    success_count: 0,
    last_used_at: null,
    enabled: 1,
  };

  assert.equal(
    withPickedSkill('hi', '/work-test', 'WORK', [{ ...baseSkill, verified: 0 }], env.mcpServers),
    null
  );

  // withPickedSkill rejects blocked MCP (github, notebooklm-mcp, or workAllowed: false) in WORK
  assert.equal(
    withPickedSkill(
      'hi',
      '/work-test',
      'WORK',
      [{ ...baseSkill, required_mcps_json: JSON.stringify(['github']) }],
      env.mcpServers
    ),
    null
  );
  assert.equal(
    withPickedSkill(
      'hi',
      '/work-test',
      'WORK',
      [{ ...baseSkill, required_mcps_json: JSON.stringify(['personal-only']) }],
      env.mcpServers
    ),
    null
  );

  // Verified skill with allowed WORK MCP succeeds
  const allowed = withPickedSkill('hi', '/work-test', 'WORK', [baseSkill], env.mcpServers);
  assert.ok(allowed && allowed.includes('[Skill /work-test — Work Test]'));
});

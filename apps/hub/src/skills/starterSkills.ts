import type { DomainName } from '../types.js';

export interface StarterSkillDefinition {
  id: string;
  slug: string;
  name: string;
  description: string;
  version: string;
  role: string;
  domains: DomainName[];
  requiredMcps: string[];
  enabled: boolean;
  promptTemplate: string;
}

export const STARTER_SKILLS: StarterSkillDefinition[] = [
  {
    id: 'skill-develop',
    slug: '/develop',
    name: 'Design-First Development',
    description: 'Write a vault design proposal and await approval before implementing.',
    version: '1.4.0',
    role: 'system-design',
    domains: ['WORK', 'PERSONAL', 'EXTRAS'],
    requiredMcps: ['herdr-core', 'obsidian-vault-mcp'],
    enabled: true,
    promptTemplate:
      'Spawn system-design (Claude Opus) to write a proposal note in Proposals/{{slug}}.md under the vault path given in the <niu-vault> brief and await explicit approval before implementing.',
  },
  {
    id: 'skill-dual-review',
    slug: '/dual-review',
    name: 'Release Dual Review',
    description: 'Run reviewer and tester in parallel before release.',
    version: '1.2.1',
    role: 'reviewer',
    domains: ['WORK', 'PERSONAL'],
    requiredMcps: ['herdr-core', 'remote-ssh'],
    enabled: true,
    promptTemplate:
      'Run reviewer and tester (OpenCode) in parallel on {{base}}...HEAD before release.',
  },
  {
    id: 'skill-ui-audit',
    slug: '/ui-audit',
    name: 'Screenshot UI Audit',
    description: 'Address numbered marks in an attached annotated screenshot.',
    version: '0.9.0',
    role: 'ui-design',
    domains: ['PERSONAL', 'EXTRAS'],
    requiredMcps: ['herdr-core'],
    enabled: true,
    promptTemplate: 'Address each numbered mark in the attached annotated screenshot.',
  },
  {
    id: 'skill-git-stage',
    slug: '/git-stage',
    name: 'Safe Git Stage & Security Audit',
    description: 'Audit modified and untracked files for leaks, then stage only safe files.',
    version: '1.0.0',
    role: 'git-ops',
    domains: ['WORK', 'PERSONAL', 'EXTRAS'],
    requiredMcps: ['herdr-core'],
    enabled: true,
    promptTemplate:
      'Review all modified and untracked files for security issues and secret leaks, then stage only the safe files using routed subagents: (1) Inspect `git status --short` and diffs. (2) Delegate a read-only audit with `role: "security-audit"` to scan diffs and untracked files for API keys, tokens, credentials, private keys, dotenv/local config overrides (`config/workspaces.json`, `config/mcps.json`), stray dirs, or WORK/PERSONAL leaks. (3) Wait for the audit report and exclude any flagged files. (4) Delegate staging with `role: "git-ops"` to `git add` only the approved files. (5) Summarize staged files, skipped/flagged files, and audit verdict.',
  },
  {
    id: 'skill-build-check',
    slug: '/build-check',
    name: 'Compile, Build, Typecheck & Test',
    description: 'Run the project\'s typecheck, build and tests, and report the results.',
    version: '1.0.0',
    role: 'bash-build',
    domains: ['WORK', 'PERSONAL', 'EXTRAS'],
    requiredMcps: ['herdr-core'],
    enabled: true,
    promptTemplate:
      'Verify that the current project compiles, builds, typechecks and passes its tests. (1) Find the project\'s own commands in AGENTS.md or CLAUDE.md, then package.json scripts, Makefile, Cargo.toml, go.mod or pyproject.toml. Do not invent commands for a step the project does not define. (2) Delegate the run with `role: "bash-build"`, in this order: typecheck or compile, build, tests. Continue after a failed step unless a later step depends on it. (3) Do not install or upgrade dependencies, edit source files, stage or commit. If a build would overwrite files that a running service is serving, say so and ask first. (4) Report each step as passed, failed or not defined, with the exact command, and the key error lines with file:line for failures. (5) If something failed, propose a fix and wait for approval.',
  },
];

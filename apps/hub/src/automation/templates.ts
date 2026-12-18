import type { StarterTemplate } from './types.js';

// Recipes remain disabled until the user has reviewed the targets.
export const starterTemplates: StarterTemplate[] = [
  {
    id: 'daily-research-brief',
    description: 'Refresh daily-brief topics on weekdays and save a dated note when anything changes.',
    name: 'Weekday Morning Daily Research Brief',
    enabled: false,
    trigger: {
      kind: 'cron',
      expression: '0 8 * * 1-5',
      timezone: 'Asia/Tokyo',
      catchUp: 'latest'
    },
    limiter: {
      enabled: true,
      preset: 'low',
      scope: 'per_run',
      allowZeroTokenCleanup: true
    },
    onLockPolicy: 'run_non_agent',
    notifyPolicy: 'on_change',
    steps: [
      {
        id: 'refresh_topics',
        name: 'Refresh tracked AI & Systems topics',
        type: 'research.refresh',
        matchTags: [
          'daily-brief'
        ],
        concurrency: 2
      },
      {
        id: 'synthesize_brief',
        name: 'Synthesize Daily Brief',
        type: 'agent.run',
        condition: 'on_previous_change',
        execution: 'headless_http',
        role: 'doc-writer',
        promptTemplate: 'Compile a concise executive Daily Brief for {{date}} from these research updates. Group by theme, highlight concrete changes, and preserve source URLs.\n\n{{#each steps.refresh_topics.topics}}## {{title}}\n{{deltaSummary}}\n{{/each}}'
      },
      {
        id: 'save_daily_note',
        name: 'Write Daily Brief to Vault',
        type: 'vault.write_note',
        condition: 'on_previous_change',
        folder: 'Notes/DailyBriefs',
        targetMode: 'by_slug',
        slugTemplate: 'daily-brief-{{date}}',
        titleTemplate: 'Daily Brief — {{date}}',
        writeMode: 'upsert',
        tags: [
          'daily-brief',
          'automation',
          'research'
        ],
        bodyTemplate: '# Daily Brief — {{date}}\n\n{{#if run.limitReached}}> ⚠️ Partial brief: token limit reached ({{run.tokensUsed}} / {{run.tokenLimit}}).\n\n{{/if}}{{#if steps.synthesize_brief.text}}{{steps.synthesize_brief.text}}{{else}}{{steps.refresh_topics.combinedDeltaMarkdown}}{{/if}}\n'
      }
    ]
  },
  {
    id: 'stop-idle-sessions',
    name: 'Stop Idle Sessions',
    description: 'At 22:00 terminate sessions idle for two hours. Sessions remain resumable.',
    enabled: false,
    trigger: { kind: 'cron', expression: '0 22 * * *', catchUp: 'none' },
    steps: [{ id: 'stop_idle', name: 'Stop idle terminals', type: 'session.stop',
      targetMode: 'idle_older_than', idleMinutes: 120, stopMode: 'terminate' }],
  },
  {
    id: 'morning-session-warmup',
    name: 'Morning Session Warmup',
    description: 'Select a project to resume its latest session on weekday mornings.',
    enabled: false,
    onLockPolicy: 'defer',
    trigger: { kind: 'cron', expression: '0 9 * * 1-5', catchUp: 'none' },
    steps: [{ id: 'warmup', name: 'Resume latest session', type: 'session.resume',
      targetMode: 'latest_for_project', permissionMode: 'ask' }],
  },
  {
    id: 'proposal-approval-kickoff',
    name: 'Proposal Approval Kickoff',
    description: 'Select a project and filter approvals to that project before enabling.',
    enabled: false,
    onLockPolicy: 'defer',
    trigger: { kind: 'event', event: 'vault:proposal:approved', filter: { projectId: '' } },
    limiter: { enabled: true, preset: 'medium', scope: 'per_run' },
    steps: [{ id: 'kickoff', name: 'Plan approved work', type: 'session.resume',
      targetMode: 'create_new', permissionMode: 'ask',
      initialPromptTemplate: 'Review the approved proposal {{run.proposalId}} and outline the implementation plan.' }],
  },
];

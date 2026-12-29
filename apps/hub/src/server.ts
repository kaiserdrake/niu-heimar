import { buildMcpLaunch, McpLaunchManager } from './mcp/launch.js';
import { registerMcpGateway } from './mcp/gateway.js';
import { settleTypedAnswer } from './answerSettle.js';
import { registerSessionMcps } from './vault/mcp.js';
import { loadConnections } from './mcp/connections.js';
import { registerMcpRoutes } from './mcp/routes.js';
import { McpSecrets } from './mcp/secrets.js';
import { McpAccess } from './mcp/access.js';
import { McpPool } from './mcp/transport.js';
import { McpProxy } from './mcp/proxy.js';
import { agentToken, registerSessionMcpRoutes } from './mcp/sessionRoutes.js';
import { redactSecrets } from './guard.js';
import { parseBlockedTerminalPrompt } from './promptParse.js';
import { registerPluginRoutes } from './pluginRoutes.js';
import { appPageCsp, ASSET_PREFIX, hubCors, redactAssetToken, registerInstalledPlugins } from './plugins/index.js';
import { latestLeadRun, sessionAttention, statusDrifted } from './sessionWaiting.js';
import { createProjectSession, missingWorktreeError } from './sessionWorktree.js';
import { staticApp } from './staticApp.js';
import { skipWhileBusy } from './pollGuard.js';
import { EventClients, type EventSocket } from './eventClients.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import { createDiscord, nearQuota } from './discord.js';
import dotenv from 'dotenv';
import Fastify, { type FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import { TraceImages, registerTraceImages, compactImages } from './traceImages.js';
import { AttachmentStore, registerAttachmentDelete, formatPromptWithAttachments } from './attachments.js';
import { registerAuthRoutes } from './auth.js';
import { allowedOrigin, registerPtyRoutes, requireSessionAgent } from './ptyRoutes.js';
import { isPty } from './ptySessions.js';
import { HcRpc } from './hcRpc.js';
import { ProjectInstructions, workerInstructions } from './projectInstructions.js';
import { hasPairedClient, registerPairing, requirePairedBrowser } from './pairing.js';
import { cleanupAllAgentsAndTasks } from './cleanup.js';
import { registerFileRoutes } from './fileRoutes.js';
import { Captures, hcCaptureSource } from './capture.js';
import { registerCaptureRoutes } from './captureRoutes.js';
import { registerWorktreeRoutes } from './worktreeRoutes.js';
import { registerVcsRoutes } from './vcsRoutes.js';
import { UsageLimitsMonitor, estimateTokens } from './usageLimits.js';
import { readCodexRuns } from './codexUsage.js';
import { INTERNAL_PROMPT_MARKER, readClaudePermissionMode, TranscriptCache } from './transcriptTailer.js';
import { TranscriptResolver } from './transcriptResolver.js';
import { notifyApproval, notifyFeedback, type ApprovalDeps } from './vault/approval.js';
import { buildVaultBrief } from './vault/brief.js';
import { buildMemoryBootBrief, extractPathsFromTask } from './vault/memoryBrief.js';
import { VaultRetrievalService } from './vault/retrieval.js';
import { VaultEmbeddingService } from './vault/embeddings.js';
import { auditProjectDrift } from './vault/driftAudit.js';
import { GitStalenessCache, type RemoteCommandRunner } from './vault/staleness.js';
import { forwardVaultEvents, registerVaultRoutes } from './vault/routes.js';
import { loadVaultSyncConfig, VAULT_SYNC_DEFAULTS, VaultGitSync } from './vault/gitSync.js';
import { createSessionContext, usesVault, replaceAgent } from './sessionContext.js';
import { VaultError, VaultService } from './vault/service.js';
import { WikiJobs } from './vault/wikiJobs.js';
import { runWikiCurator } from './vault/wikiCurator.js';
import { CuratorError } from './vault/wikiResponse.js';
import { copyWikiSession, wikiWorkerEvidence } from './vault/wikiSessionContext.js';
import type { WikiSessionEvent } from './vault/wikiPage.js';
import { wikiNoteEvidence, type SessionCapture } from './vault/wikiSnapshot.js';
import { sessionTranscripts, TranscriptLinker, type LinkableSession } from './vault/transcriptLinks.js';
import { HubDatabase, expandHome } from './db.js';
import { getMergeRequestStatus, submitMergeRequest } from './mergeRequest.js';
import { DependencyManager } from './deps.js';
import { selfUpdateStatus } from './selfUpdate.js';
import {
  HerdrCoreBridge,
  interactiveAgentCwd,
  buildHcEnv,
  sessionSendTarget,
  withPickedSkill,
  extractPtyTurnOutput,
  formatBlockedStreamNotice,
  inferProviderFromArgv,
  LOST_AGENT_ERROR,
  mapHcTerminalStatus,
  markLostAgent,
  type HcTerminalInfo,
  isAutoModeArgv,
  providerEffortArgs,
  resolveOpencodeBin,
} from './herdr.js';
import { bearer, ProviderRegistry, type RegisterProviderInput } from './providers.js';
import { captureAndStripProviderEnvKeys, ProviderSecretStore } from './providerSecrets.js';
import { ResearchConflictError, ResearchNotFoundError, ResearchService, serializeMessage, serializeRun, serializeTopic, type ResearchSseEvent } from './research.js';
import { draftSkillFromSpecs, registerSkillRoutes } from './skills/routes.js';
import { SkillHttpError, SkillsService } from './skills/service.js';
import { loadAutomationConfig } from './automation/config.js';
import { AutomationService } from './automation/engine.js';
import { registerAutomationRoutes } from './automation/routes.js';
import type { SessionControlFacade } from './automation/steps.js';
import { AgentRouter, RouteTargetError, WIKI_CURATOR_ROLE } from './routing.js';
import { buildCommitMessagePrompt, loadCommitFormats, remoteCommitFormat, resolveCommitFormat, saveCommitFormats } from './commitFormat.js';
import { exportRoutingMarkdown, routingExportModels } from './routingExport.js';
import { TerminalManager } from './terminal.js';
import type {
  AgentRunRecord,
  ChatAttachment,
  DomainName,
  PermissionMode,
  ProjectConfig,
  ProposalStatus,
  ResearchAutomationMeta,
  ResearchCitation,
  ResearchGroundingMode,
  ResearchModelSlot,
  ProviderId,
  ProviderPatch,
  RouteTarget,
  RoutingConfigFile,
  SessionRecord,
  TaskComplexity,
  WorkspaceConfigFile,
} from './types.js';
import { registerSessionDirectoryRoutes } from './sessionDirectoryRoutes.js';
import { createRemoteLaunchFolder, createSessionDirectory, DirectoryError, removeRemoteLaunchFolder } from './sessionDirectory.js';
import { isDomain } from './vaultfs.js';
import { shellQuotePath, WorkspaceService, hiddenProjectDomains, isValidSshTarget } from './workspace.js';
import { worktreePolicy } from './worktreePolicy.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '../../..');
const CONFIG_DIR = path.join(ROOT_DIR, 'config');
dotenv.config({ path: path.join(ROOT_DIR, '.env') });
// Held by the hub only: every agent terminal and command inherits process.env.
const envProviderKeys = captureAndStripProviderEnvKeys(process.env);
const providerSecrets = new ProviderSecretStore(
  expandHome(process.env.NIU_STATE_DIR || '~/.local/state/niu-heimar-ide'),
  envProviderKeys,
);

const HUB_HOST = process.env.HUB_HOST || '127.0.0.1';
const HUB_PORT = Number(process.env.HUB_PORT || 8765);

function loadJson<T>(relPrimary: string, relFallback: string): T {
  const p1 = path.join(ROOT_DIR, relPrimary);
  const p2 = path.join(ROOT_DIR, relFallback);
  return JSON.parse(fs.readFileSync(fs.existsSync(p1) ? p1 : p2, 'utf8')) as T;
}

const mcpServers = loadConnections(CONFIG_DIR);
let worktreeByDefault = process.env.NIU_WORKTREE_DEFAULT !== 'false';

/**
 * Replaced in one step, so a reader never sees half a file. Callers must not await between reading the
 * file and saving it, or a change made meanwhile is lost.
 */
function saveWorkspaces(config: WorkspaceConfigFile) {
  const file = path.join(ROOT_DIR, 'config/workspaces.json');
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file;
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, target);
}

const projectsById = new Map<string, ProjectConfig>();

let registeredMachines: WorkspaceConfigFile['machines'] = [];

/** Project folders the last Spaces refresh found deleted on each SSH machine. */
const missingRemoteDirs = new Map<string, Set<string>>();

function resolveWorkspaces(forInspection = false): WorkspaceConfigFile {
  const raw = loadJson<WorkspaceConfigFile>('config/workspaces.json', 'config/workspaces.example.json');
  const workspaceRoot = expandHome(process.env.NIU_WORKSPACE_ROOT || '~/WORKSPACE');

  const resolvedMachines = raw.machines.map((m) => {
    const resolvedDomains = m.domains.map((d) => {
      if (d.projects.some(p => p.id.startsWith('dir:'))) throw new Error('Project ids starting with dir: are reserved');
      if (m.type !== 'local') {
        const missing = missingRemoteDirs.get(m.id);
        return forInspection || !missing ? d : { ...d, projects: d.projects.filter(p => !missing.has(p.path)) };
      }

      // 1. Keep only configured local projects that actually exist on disk.
      const hiddenSet = new Set(
        (m.hiddenProjects || []).map((hp) => path.resolve(expandHome(hp)))
      );
      const projects: Array<{ id: string; name: string; path: string }> = [];
      const seenPaths = new Set<string>();
      for (const p of d.projects) {
        const abs = path.resolve(expandHome(p.path));
        if (hiddenSet.has(abs)) continue;
        if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
          projects.push(p);
          seenPaths.add(abs);
        }
      }

      // 2. Auto-discover real project directories under ~/WORKSPACE/<DOMAIN>/ (excluding hidden ones).
      const domainDir = path.join(forInspection && m.workspaceRoot ? expandHome(m.workspaceRoot) : workspaceRoot, d.name);
      if (fs.existsSync(domainDir) && fs.statSync(domainDir).isDirectory()) {
        const entries = fs
          .readdirSync(domainDir, { withFileTypes: true })
          .filter((ent) => ent.isDirectory() && !ent.name.startsWith('.'))
          .sort((a, b) => a.name.localeCompare(b.name));
        for (const ent of entries) {
          const abs = path.resolve(domainDir, ent.name);
          if (seenPaths.has(abs) || hiddenSet.has(abs)) continue;
          seenPaths.add(abs);
          const slug = ent.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project';
          projects.push({
            id: `${m.id}-${d.name.toLowerCase()}-${slug}`,
            name: ent.name,
            path: forInspection ? abs : `~/WORKSPACE/${d.name}/${ent.name}`,
          });
        }
      }

      if (forInspection) {
        // Keep configured roots even when absent during discovery.
        for (const p of d.projects) {
          if (!seenPaths.has(path.resolve(expandHome(p.path)))) projects.push(p);
        }
      }
      return { ...d, projects };
    });

    return { ...m, domains: resolvedDomains };
  });

  if (forInspection) return { ...raw, machines: resolvedMachines };
  registeredMachines = resolvedMachines;
  projectsById.clear();
  for (const m of resolvedMachines) {
    for (const d of m.domains) {
      for (const p of d.projects) {
        projectsById.set(p.id, {
          id: p.id,
          name: p.name,
          path: p.path,
          machineId: m.id,
          host: m.host,
          type: m.type,
          sshAlias: m.sshAlias,
          domain: d.name,
          vcs: d.vcs,
          allowPersonalMcps: d.allowPersonalMcps,
        });
      }
    }
  }

  return { machines: resolvedMachines };
}

resolveWorkspaces();

const db = new HubDatabase();
const {
  projectForSession, sessionScope, vaultSessionInfo, agentCwd, workFolder,
  isRemoteSession, projectLaunch, wrongLaunchFolder, matchCodexRun,
} = createSessionContext(projectsById, () => registeredMachines, id => db.getSession(id));
// Legacy records had only a project id. Pin their current configured domain once, so moving a
// project later cannot carry its existing sessions' terminal or note context into its new wiki.
const pinLegacySessionDomain = db.db.prepare('UPDATE sessions SET project_domain = ? WHERE project_id = ? AND project_domain IS NULL');
for (const project of projectsById.values()) pinLegacySessionDomain.run(project.domain, project.id);
const attachments = new AttachmentStore();
const traceImages = new TraceImages();
const imageScope = (id: string, domain: string) => JSON.stringify([domain, id]);
const saveImage = (id: string, domain: string) => (data: string) => traceImages.store(imageScope(id, domain), data);
const usageLimits = new UsageLimitsMonitor();
const discord = createDiscord(expandHome(process.env.NIU_STATE_DIR || '~/.local/state/niu-heimar-ide'));
// Read above and used by the hub only: shells and agent processes inherit process.env.
for (const name of Object.keys(process.env)) {
  if (name.startsWith('DISCORD_WEBHOOK_')) delete process.env[name];
}
const depsManager = new DependencyManager(ROOT_DIR);
const providerRegistry = new ProviderRegistry(ROOT_DIR, depsManager, db.listSessions().length > 0, providerSecrets, () => {
  router = createRouter();
});
const createRouter = () => new AgentRouter(ROOT_DIR, provider => discord.limit(provider, true), providerRegistry);
let router = createRouter();
const hcRpc = new HcRpc();
const herdr = new HerdrCoreBridge(undefined, providerRegistry.getProbedEffortLaunch.bind(providerRegistry));
const workspace = new WorkspaceService();
const directories = createSessionDirectory(workspace, () => resolveWorkspaces(true));
const terminals = new TerminalManager();
const captures = new Captures(path.join(expandHome(process.env.NIU_STATE_DIR || '~/.local/state/niu-heimar-ide'), 'captures'));

class LeadProviderError extends Error {
  readonly statusCode = 422;
  readonly code = 'lead_provider_blocked';
}

function requireLeadProvider(provider: ProviderId, domain: DomainName) {
  if (!providerRegistry.isProviderAllowed(provider, domain)) {
    throw new LeadProviderError(`Provider "${provider}" is not allowed in WORK. Switch the lead to an allowed provider.`);
  }
}

function defaultLeadFor(domain: DomainName, excluded?: ProviderId): RouteTarget | undefined {
  const { defaultOrchestrator: primary, defaultOrchestratorFallback: fallback } = router.getConfig();
  if (primary.provider !== excluded && providerRegistry.isProviderAllowed(primary.provider, domain)) return primary;
  return fallback && fallback.provider !== excluded && providerRegistry.isProviderAllowed(fallback.provider, domain) ? fallback : undefined;
}

function resolveLead(domain: DomainName, chosen?: RouteTarget, excluded?: ProviderId): RouteTarget {
  if (chosen) {
    requireLeadProvider(chosen.provider, domain);
    return chosen;
  }
  const lead = defaultLeadFor(domain, excluded);
  if (!lead && excluded) throw new LeadProviderError('Choose a lead available for this SSH directory.');
  if (!lead) throw new LeadProviderError('No configured default lead is allowed in WORK. Choose an allowed lead.');
  return lead;
}

function excludedProvider(session?: SessionRecord): ProviderId | undefined {
  return session?.workspace_mode === 'directory' && session.machine_target !== 'local' ? 'codex' : undefined;
}

function delegationPolicy(id: string) {
  const session = db.getSession(id);
  return router.renderDelegationPolicy(id, hubUrl, sessionScope(session)?.domain, excludedProvider(session));
}

function checkDirectoryProvider(remote: boolean, provider: ProviderId) {
  if (remote && provider === 'codex') {
    throw new DirectoryError('provider_unavailable', 'Codex SSH access is unverified. Choose another provider.');
  }
}

async function readyDirectory(session: SessionRecord, provider?: ProviderId) {
  if (session.workspace_mode !== 'directory') return;
  if (provider) checkDirectoryProvider(session.machine_target !== 'local', provider);
  try {
    return await directories.assertDirectoryReady(session);
  } catch (err) {
    if (err instanceof DirectoryError) {
      if (err.code === 'machine_unknown') throw new DirectoryError('machine_changed');
      if (['directory_missing', 'directory_invalid', 'directory_blocked'].includes(err.code)) {
        throw new DirectoryError('directory_changed', err.message + ' — ' + session.worktree_path);
      }
    }
    throw err;
  }
}

function readyProject(session: SessionRecord, provider?: ProviderId, purpose?: 'commit' | 'shell') {
  return projectLaunch(session, directories, () => agentsBlocked, provider, purpose);
}

async function shellLaunch(session: SessionRecord) {
  return usesVault(session) ? (await readyProject(session, undefined, 'shell'))?.cwd : readyDirectory(session);
}

herdr.sessionLaunch = sessionLaunch;
async function sessionLaunch(id: string, provider: ProviderId, role?: string, purpose?: 'commit'): Promise<{ cwd: string; brief?: string; remoteProject?: boolean } | undefined> {
  const session = db.getSession(id);
  if (!session) throw new Error('Session no longer exists');
  const cwd = await readyDirectory(session, provider);
  if (role === 'orchestrator' || role === 'orchestrator-parked') {
    requireLeadProvider(provider, sessionScope(session)?.domain ?? 'WORK');
  }
  if (usesVault(session)) return readyProject(session, provider, purpose);
  if (!cwd) return;
  if (agentsBlocked || db.getSession(id)?.status !== 'active') throw new Error('Session cannot start');
  const target = session.machine_target!;
  if (target === 'local') return { cwd };
  const command = 'cd -- ' + shellQuotePath(session.worktree_path!) + ' && pwd';
  const brief = [
    'You run on the hub. The launch folder is empty and must never be used for project work. Attachments stay on the hub.',
    'Work only over SSH on machine ' + JSON.stringify(session.machine_id) + ' in ' + JSON.stringify(session.worktree_path) + '.',
    'Use this command, replacing pwd with each remote command and preserving shell quoting:',
    'ssh -o BatchMode=yes -o ConnectTimeout=8 ' + shellQuotePath(target) + ' ' + shellQuotePath(command),
    'Read AGENTS.md and CLAUDE.md there if present. If SSH fails, stop and report it. Never switch to a local copy.',
  ].join('\n');
  return { cwd, brief };
}

const eventClients = new EventClients((queued) => {
  app.log.warn({ queued }, 'Dropped a slow event client; it reconnects and resyncs');
});
/** Composer runs still in flight per terminal. A key is present only while it has one. */
const activeComposerRuns = new Map<string, Set<string>>();
function endComposerRun(key: string, runId: string) {
  const runs = activeComposerRuns.get(key);
  if (runs?.delete(runId) && !runs.size) activeComposerRuns.delete(key);
}
/** Polls that stream delegated workers, keyed by session and terminal. `stop` also closes the stream. */
const subagentWatches = new Map<string, { timer: ReturnType<typeof setInterval>; stop: () => void }>();
/** A hung worker reports "working" for ever, so no poll outlives this. */
const SUBAGENT_WATCH_MAX_MS = 6 * 60 * 60_000;
function stopSubagentWatches(sessionId: string, herdrId?: string) {
  for (const [key, watch] of subagentWatches) {
    if (herdrId ? key === `${sessionId}:${herdrId}` : key.startsWith(`${sessionId}:`)) watch.stop();
  }
}
const activePtyStreamRuns = new Map<
  string,
  { runId: string; startedAt: number; lastSummary: string; actSeq: number }
>();

/** The web app shows agents with this summary as terminated rather than done. */
const TERMINATED_SUMMARY = 'Terminated';

function wasTerminated(term: { state?: string; reason?: string | null } | undefined): boolean {
  return term?.state === 'finished' && (term.reason === 'killed' || term.reason === 'lost');
}

/** The terminal state sent to the web app. "lost": the agent died and hc brought its terminal back as a shell. */
function hcStateOf(term: { state: string; reason?: string | null } | undefined): string {
  return term ? (term.reason === 'lost' ? 'lost' : term.state) : 'missing';
}

function extractTerminalStatusSummary(term: { status?: unknown } | null | undefined): string {
  if (!term || !term.status || typeof term.status !== 'object') return '';
  const st = term.status as { msg?: string; summary?: string };
  return String(st.msg || st.summary || '').trim();
}

function cleanTerminalTail(raw: string, maxLines = 22): string {
  return raw
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0 && !/^[─━═╭╰│\s]+$/.test(l))
    .slice(-maxLines)
    .join('\n');
}

const activeBlockedPrompts = new Map<string, string>();
const lastPromptActionByKey = new Map<
  string,
  { resolutionKind: 'approved' | 'approved_once' | 'rejected' | 'resolved'; optionLabel?: string; at: number }
>();

function classifyServerPromptResolution(
  optionLabel?: string,
  optionKind?: 'approve' | 'deny' | 'neutral'
): 'approved' | 'approved_once' | 'rejected' | 'resolved' {
  const lower = (optionLabel || '').toLowerCase();
  if (optionKind === 'deny' || /\b(no|deny|reject|cancel|decline|abort|skip|esc)\b/.test(lower)) {
    return 'rejected';
  }
  if (/\b(once|this time|allow once|single)\b/.test(lower)) {
    return 'approved_once';
  }
  if (optionKind === 'approve' || /\b(yes|allow|approve|accept|always|confirm|continue|ok)\b/.test(lower)) {
    return 'approved';
  }
  return 'resolved';
}
const lastTranscriptSync = new Map<string, string>();

const transcriptResolver = new TranscriptResolver({
  getTerminal: (address) => herdr.getTerminal(address),
  stateFile: path.join(expandHome(process.env.NIU_STATE_DIR || '~/.local/state/niu-heimar-ide'), 'transcript-owners.json'),
});

const transcriptCache = new TranscriptCache();

/**
 * One agent's rich transcript, found through its own terminal's process: other sessions' leads and
 * workers may share a folder, including the hub home directory for SSH projects.
 */
async function readAgentTranscript(
  sess: SessionRecord | undefined,
  provider: ProviderId,
  herdrId: string
): Promise<ReturnType<TranscriptCache['read']>> {
  const scope = sessionScope(sess);
  if (!scope) return { filePath: null, mtimeMs: 0, blocks: [] };
  const found = await transcriptResolver.resolve(herdrId, provider, { sessionId: scope.id, domain: scope.domain });
  const images = imageScope(scope.id, scope.domain);
  return transcriptCache.read(provider, found?.file ?? null, 24, {
    scope: images,
    save: saveImage(scope.id, scope.domain),
    has: (ref) => traceImages.get(images, ref) !== undefined,
  });
}

/** SQLite `datetime('now')` is UTC without a zone suffix. */
function sessionStartMs(sess?: { created_at: string }): number {
  return sess ? Date.parse(`${sess.created_at.replace(' ', 'T')}Z`) || 0 : 0;
}

// Keep Lead Stream transcripts continuously synced even when the user works directly in PTY mode.
let lastAttention: string | undefined;
let refreshAttention: ((joiners?: Set<EventSocket>) => void) | undefined;
let pollingLeads = false;
const leadPtyStreamPoller = setInterval(() => {
  if (pollingLeads) return;
  if (!discord.watchAgents && !eventClients.size) return;
  pollingLeads = true;
  void (async () => {
    try {
      // Taken now: a client joining during this pass gets its snapshots from the next one.
      const joiners = eventClients.joiners();
      const liveTerms = await herdr.sharedTerminals(false, discord.watchAgents);
      const byAddr = new Map(liveTerms.map((t) => [t.address, t]));
      const allActiveAgents = db.listAllActiveAgents();
      if (discord.watchAgents) {
        discord.blocked(allActiveAgents.flatMap(agent => {
          const term = byAddr.get(agent.herdr_id);
          if (term?.state !== 'live' || mapHcTerminalStatus(term) !== 'blocked'
            || (term.labels?.session && term.labels.session !== agent.session_id)) return [];
          const session = db.getSession(agent.session_id);
          const project = session && projectForSession(session);
          return [{
            id: agent.id, domain: project?.domain ?? 'WORK',
            session: session?.title, project: project?.name,
            agent: agent.name, role: agent.role, provider: agent.provider,
            prompt: extractTerminalStatusSummary(term),
          }];
        }));
        void discord.flush();
      }
      if (!eventClients.size) return;
      // Status events are handled by separate `hc get` calls that can fail or finish out of order, which
      // left "working" recorded (and shown) for good. This snapshot is the truth: repair any difference.
      for (const agent of allActiveAgents) {
        const term = byAddr.get(agent.herdr_id);
        if (term?.state === 'live' && (!term.labels?.session || term.labels.session === agent.session_id)
          && statusDrifted(agent.status, mapHcTerminalStatus(term), Boolean(term.status?.state))) {
          await syncHcTerminalToSession(term);
        } else if (term?.reason === 'lost' && term.labels?.session === agent.session_id
          && (agent.summary !== TERMINATED_SUMMARY || agent.status !== 'done')) {
          await syncHcTerminalToSession(term);
        }
      }
      const activeLeads = allActiveAgents.filter((a) => a.role === 'orchestrator' || !a.parent_agent_id);

      // Watch all active agents for blocked approval/selection prompts so Stream view can answer inline
      for (const ag of allActiveAgents) {
        const bKey = `${ag.session_id}:${ag.herdr_id}`;
        const term = byAddr.get(ag.herdr_id);
        const st = term ? mapHcTerminalStatus(term) : 'idle';
        if (st === 'blocked') {
          const summary = extractTerminalStatusSummary(term);
          let raw = '';
          try {
            raw = await herdr.readTerminalText(ag.herdr_id, 40);
          } catch {
            // ignore
          }
          const parsed = parseBlockedTerminalPrompt(raw, summary);
          if (ag.provider === 'claude' && term?.state === 'live'
            && (!term.labels?.session || term.labels.session === ag.session_id)
            && term.argv?.includes('--dangerously-skip-permissions')
            && /Bypass Permissions mode/i.test(raw)) {
            // Keep manual choices available if the shared confirmation fails.
            if (await herdr.acceptClaudeBypassPromptIfPresent(ag.herdr_id).catch(() => false)) continue;
          }
          const sig = `${parsed.title}|${parsed.options.map((o) => o.label).join('|')}|${parsed.preview.slice(-120)}`;
          if (activeBlockedPrompts.get(bKey) !== sig) {
            activeBlockedPrompts.set(bKey, sig);
            emitEvent('agent:prompt:blocked', {
              sessionId: ag.session_id,
              herdrId: ag.herdr_id,
              agentName: ag.name || ag.role || ag.herdr_id,
              provider: ag.provider,
              model: ag.model,
              title: parsed.title,
              preview: parsed.preview,
              options: parsed.options,
            });
          }
        } else if (activeBlockedPrompts.has(bKey)) {
          activeBlockedPrompts.delete(bKey);
          const recentAction = lastPromptActionByKey.get(bKey);
          const hasRecent = recentAction && Date.now() - recentAction.at < 15_000;
          if (recentAction) lastPromptActionByKey.delete(bKey);
          emitEvent('agent:prompt:cleared', {
            sessionId: ag.session_id,
            herdrId: ag.herdr_id,
            ...(hasRecent
              ? { resolutionKind: recentAction.resolutionKind, optionLabel: recentAction.optionLabel }
              : {}),
          });
        }
      }

      const latestRuns = new Map<string, { kind: string; pendingTasks?: string[] }>();
      for (const lead of activeLeads) {
        const key = `${lead.session_id}:${lead.herdr_id}`;

        // 1. Rich structured JSONL transcript sync for Claude Code & Antigravity (thinking, tool calls, full prose)
        if (lead.provider === 'gemini-neon' || lead.provider === 'claude') {
          const rich = await readAgentTranscript(db.getSession(lead.session_id), lead.provider, lead.herdr_id);
          if (rich.filePath && rich.blocks.length > 0) {
            const run = latestLeadRun(rich.blocks);
            if (run) latestRuns.set(key, run);
            // A quiet run is closed by its age, with no write to the file: sync on that change too.
            const version = `${rich.mtimeMs}:${run?.status}`;
            const changed = lastTranscriptSync.get(key) !== version;
            if (changed || joiners.size) {
              lastTranscriptSync.set(key, version);
              eventClients.snapshot(eventMessage('agent:transcript:sync', {
                sessionId: lead.session_id,
                herdrId: lead.herdr_id,
                blocks: rich.blocks,
              }), changed, joiners);
            }
            // A screen-tracked run opened before the transcript was found would never be closed.
            const stray = activePtyStreamRuns.get(key);
            if (stray) {
              activePtyStreamRuns.delete(key);
              emitEvent('agent:run:done', {
                sessionId: lead.session_id,
                herdrId: lead.herdr_id,
                runId: stray.runId,
                status: 'done',
                durationMs: Date.now() - stray.startedAt,
              });
            }
            continue;
          }
        }

        if (activeComposerRuns.has(key)) continue;

        const term = byAddr.get(lead.herdr_id);
        const st = term ? mapHcTerminalStatus(term) : 'idle';
        const summary = extractTerminalStatusSummary(term);
        const current = activePtyStreamRuns.get(key);

        if (st === 'working' || st === 'blocked') {
          if (!current) {
            const startedAt = Date.now();
            const runId = `pty:${lead.herdr_id}:${startedAt}`;
            const initActs = summary
              ? [
                  {
                    id: `${runId}:st-1`,
                    kind: 'status' as const,
                    label: summary,
                    status: 'running' as const,
                    startedAt,
                    provider: lead.provider,
                    herdrId: lead.herdr_id,
                  },
                ]
              : [];
            activePtyStreamRuns.set(key, {
              runId,
              startedAt,
              lastSummary: summary,
              actSeq: initActs.length,
            });
            emitEvent('agent:run:start', {
              sessionId: lead.session_id,
              herdrId: lead.herdr_id,
              runId,
              startedAt,
              provider: lead.provider,
              model: lead.model,
              activities: initActs,
            });
          } else if (summary && summary !== current.lastSummary) {
            current.lastSummary = summary;
            current.actSeq += 1;
            emitEvent('agent:run:activity', {
              sessionId: lead.session_id,
              herdrId: lead.herdr_id,
              runId: current.runId,
              activity: {
                id: `${current.runId}:st-${current.actSeq}`,
                kind: 'status',
                label: summary,
                status: 'running',
                startedAt: Date.now(),
                provider: lead.provider,
                herdrId: lead.herdr_id,
              },
            });
          }
        } else if (current) {
          activePtyStreamRuns.delete(key);
          let tail = '';
          try {
            const raw = await herdr.readTerminalText(lead.herdr_id, 60);
            tail = cleanTerminalTail(raw, 24);
          } catch {
            // ignore
          }
          const session = db.getSession(lead.session_id);
          const project = sessionScope(session);
          tail = compactImages(tail, project && saveImage(lead.session_id, project.domain));
          emitEvent('agent:run:done', {
            sessionId: lead.session_id,
            herdrId: lead.herdr_id,
            runId: current.runId,
            status: st === 'error' ? 'error' : 'done',
            durationMs: Date.now() - current.startedAt,
            output: tail || current.lastSummary || 'Finished',
          });
        }
      }
      // Reuse the latest terminal snapshot for immediate acknowledgement updates.
      refreshAttention = (joiners: Set<EventSocket> = new Set()) => {
        const agents = db.listAllActiveAgents();
        const attention = sessionAttention(agents.map(agent => {
          const term = byAddr.get(agent.herdr_id);
          return { ...agent, hc_state: hcStateOf(term), status: term ? mapHcTerminalStatus(term) : 'idle' };
        }), latestRuns);
        // Statuses go along because an agent list fetched just before a change can reach the browser after it.
        const statuses = Object.fromEntries(agents.map(agent => [agent.id, agent.status]).sort());
        const signature = JSON.stringify({ attention, statuses });
        const changed = signature !== lastAttention;
        if (changed || joiners.size) {
          eventClients.snapshot(eventMessage('sessions:attention', { attention, statuses }), changed, joiners);
          lastAttention = signature;
        }
      };
      refreshAttention(joiners);
      eventClients.joined(joiners);
    } catch {
      // best-effort background sync
    } finally {
      pollingLeads = false;
    }
  })();
}, 2000);
leadPtyStreamPoller.unref?.();
// Quota and health summaries do not depend on terminal availability.
const discordSummaryTimer = setInterval(() => void discord.flush(false), 15_000);
discordSummaryTimer.unref();

let automationService: AutomationService | null = null;

function eventMessage(event: string, payload: unknown): string {
  return JSON.stringify({ event, payload, ts: Date.now() });
}

function emitEvent(event: string, payload: unknown): void {
  eventClients.broadcast(eventMessage(event, payload));
  if (automationService && payload && typeof payload === 'object') {
    if (event === 'research:run:done' && (payload as { status?: string }).status !== 'error') {
      automationService.handleInternalEvent('research:topic:refreshed', payload as Record<string, unknown>);
    } else if (event === 'session:updated' && (payload as { status?: string }).status === 'archived') {
      automationService.handleInternalEvent('session:archived', payload as Record<string, unknown>);
    }
  }
}

const vault = new VaultService(db, { sessionInfo: vaultSessionInfo, project: id => projectsById.get(id) });
const instructions = new ProjectInstructions(db, vault, workspace);
const runRemote: RemoteCommandRunner = (project, command, cwd) => workspace.runCommand(project, command, cwd);
const stalenessCache = new GitStalenessCache({
  getProject: id => projectsById.get(id),
  runRemote,
});
const vaultRetrieval = new VaultRetrievalService({ db, vault, staleness: stalenessCache });
const vaultEmbeddings = new VaultEmbeddingService({
  db,
  vault,
  provider(id, domain) {
    const provider = providerRegistry.getProvider(id);
    const openAi = provider?.transport === 'openai-http';
    if (!provider?.enabled || (!openAi && provider.transport !== 'ollama-http') || !provider.baseUrl ||
        (domain === 'WORK' && !provider.allowInWorkDomain)) return null;
    return { baseUrl: provider.baseUrl, apiKey: providerSecrets.getKey(id), openAi };
  },
  selected: () => router.getConfig().embeddingDefault,
});
vaultRetrieval.setSemanticFallback(vaultEmbeddings.semanticFallback);
const unsubscribeEmbeddings = vault.subscribe(e => {
  if (e.type === 'updated') vaultEmbeddings.enqueueNote(e.note.id);
});
vaultEmbeddings.backfill();
forwardVaultEvents(vault, emitEvent);

const researchService = new ResearchService({
  discord,
  db,
  providerRegistry,
  providerSecrets,
  getRouter: () => router,
  attachments,
  broadcastEvent: emitEvent,
  vaultDir: vault.store.getVaultDir(),
});
researchService.syncTopicModels();

const skillsService = new SkillsService({
  db,
  configDir: CONFIG_DIR,
  getMcpConfigs: () => mcpServers,
  onSkillsUpdated: (payload) => emitEvent('skills:updated', payload),
  onSyncChanged: (status) => emitEvent('skills:sync', status),
});

function sessionVaultDirs(sessionId: string): string[] {
  const info = vaultSessionInfo(sessionId);
  return info ? [path.join(vault.store.getVaultDir(), info.domain)] : [];
}

function buildSessionVaultBrief(sessionId: string): string {
  const info = vaultSessionInfo(sessionId);
  if (!info) return '';
  return buildVaultBrief({
    vaultDir: vault.store.getVaultDir(),
    domain: info.domain,
    sessionId: info.id,
    projectId: info.projectId,
  });
}

const transcriptLinker = new TranscriptLinker(vault);
let transcriptScanRunning = false;
async function scanTranscriptsForNotes(): Promise<void> {
  if (transcriptScanRunning) return;
  transcriptScanRunning = true;
  try {
    const active = db.listSessions().flatMap((sess) => {
      const domain = sessionScope(sess)?.domain;
      return domain && sess.status === 'active' ? [{ sess, domain }] : [];
    });
    const transcripts = await sessionTranscripts(active.map(({ sess, domain }) => ({
      id: sess.id,
      domain,
      recorded: db.listSessionAgents(sess.id).nodes.map((n) => n.herdr_id).filter(Boolean),
    })), () => hcRpc.sharedTerminalList(), transcriptResolver);
    transcriptLinker.scan(active.map(({ sess }): LinkableSession => ({
      id: sess.id,
      cwd: projectForSession(sess) ? (usesVault(sess) && !isRemoteSession(sess) ? path.resolve(interactiveAgentCwd(agentCwd(sess))) : agentCwd(sess)) : '',
      usesVault: usesVault(sess),
      startedAt: sessionStartMs(sess),
      transcripts: transcripts.get(sess.id) ?? [],
    })));
  } finally {
    transcriptScanRunning = false;
  }
}

const ensureLeadInFlight = new Map<string, Promise<string | null>>();

function getSessionLead(sessionId: string) {
  const { nodes } = db.listSessionAgents(sessionId);
  return nodes.find((n) => n.role === 'orchestrator' || !n.parent_agent_id) || nodes[0];
}

function stripAnsiForHandoff(raw: string): string {
  return raw
    // OSC sequences (BEL or ST terminated)
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, '')
    // CSI sequences
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '')
    // Other 2-byte ESC sequences
    .replace(/\u001b[@-Z\\-_]/g, '')
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Leads that already received the delegation brief (key: `${sessionId}:${herdrId}`). */
const briefedAgents = new Set<string>();
/** The routing each briefed lead last received, so a later change reaches it with its next message. */
const sentRouting = new Map<string, string>();

const DELEGATION_BRIEF_OPEN = '<niu-delegation-policy>';
const DELEGATION_BRIEF_CLOSE = '</niu-delegation-policy>';

/**
 * Tells a Main Lead that it is an orchestrator inside niu-heimar and how to hand work to routed workers.
 * Without this, nothing in the lead's context mentions the delegate API, so it just does everything itself.
 */
const hubUrl = `http://${HUB_HOST === '0.0.0.0' ? '127.0.0.1' : HUB_HOST}:${HUB_PORT}`;

async function sessionMemoryBrief(sessionId: string, role: string, activePaths?: string[]): Promise<string> {
  const info = vaultSessionInfo(sessionId);
  if (!info) return '';
  try {
    const brief = await buildMemoryBootBrief({
      vault, retrieval: vaultRetrieval, domain: info.domain, projectId: info.projectId,
      projectName: projectsById.get(info.projectId)?.name, sessionId, role, activePaths, hubUrl,
    });
    return brief.text;
  } catch (err) {
    app.log.warn({ err, sessionId }, 'Unable to build vault memory brief');
    return '';
  }
}

/** Agents keep extra worktrees in the same `<parent>/.worktrees/<project>` folder niu-heimar uses for session worktrees. */
function sessionWorktreePolicy(sessionId: string) {
  const sess = db.getSession(sessionId);
  if (!sess) return undefined;
  const project = sess.workspace_mode === 'directory' ? undefined : projectForSession(sess);
  const rawPath = project && (project.type === 'local' ? expandHome(project.path) : project.path);
  return worktreePolicy({
    enabled: !!sess.worktree_enabled,
    base: project && rawPath ? `${path.posix.dirname(rawPath)}/.worktrees/${project.name}` : null,
    remoteMachine: project?.type === 'ssh' ? project.machineId : undefined,
  });
}
herdr.worktreePolicy = sessionWorktreePolicy;
// A session whose domain cannot be told is treated as WORK.
herdr.sessionDomain = id => sessionScope(db.getSession(id))?.domain ?? 'WORK';

async function buildLeadDelegationBrief(sessionId: string, header?: string) {
  const session = db.getSession(sessionId);
  const hasVault = session && usesVault(session);
  const block = await instructions.brief(sessionId, projectsById);
  const memory = await sessionMemoryBrief(sessionId, 'orchestrator');
  const render = (auth?: string) => [
    DELEGATION_BRIEF_OPEN,
    'You are the Main Lead orchestrator of a niu-heimar session. Do not do all the work yourself:',
    '- Delegate self-contained subtasks (implementation, research, tests, code review, docs) to routed worker agents so they run in parallel and on the cheapest suitable model. Break larger requests into independent subtasks, then review and integrate the results.',
    '- Do minor work yourself when that costs fewer tokens than briefing a worker: small edits, quick lookups, short answers and coordination.',
    '- If you spawn workers, say which ones and summarize their results to the user.',
    "- Do NOT run the project's test harness (full test suites, typecheck/build loops) after every change. Only when the user requests /git-stage, first suggest running the test harness and run it before staging if they agree.",
    ...(sessionWorktreePolicy(sessionId)?.rules ?? []),
    ...(hasVault ? [
      '- When the user clearly approves or rejects a proposal in this chat, record it right away so the Notes and Proposals view matches:',
      `  curl -sS -X POST ${hubUrl}/api/vault/notes/<note id>/decision -H 'Content-Type: application/json' -d '{"sessionId":"${sessionId}","decision":"approved|rejected","baseVersion":<version the user saw>}'`,
      "  The note id and version are in the note's frontmatter. Only record the user's own decision, never your judgement or a worker's report; if it is unclear which proposal or decision they mean, ask. Do not edit the status in the file.",
    ] : []),
    '',
    delegationPolicy(sessionId),
    mcpLaunches.brief(sessionId, auth),
    '',
    buildSessionVaultBrief(sessionId),
    ...(memory ? [memory] : []),
    ...(block ? ['Do not paste the project instructions block into delegated tasks. The hub supplies it to each worker.', block] : []),
    DELEGATION_BRIEF_CLOSE,
  ].join('\n');
  return { headless: render(), interactive: render(header) };
}

async function buildLeadHandoffPrompt(params: {
  sessionTitle: string;
  oldLead?: AgentRunRecord;
  project?: ProjectConfig;
  cwd: string;
  workers: AgentRunRecord[];
  workersStopped?: boolean;
  directory?: boolean;
}): Promise<string | undefined> {
  const sections: string[] = [];

  try {
    if (!params.project) throw new Error('Machine unavailable');
    const gitRes = await workspace.runCommand(
      params.project,
      'git status --short && echo "---DIFFSTAT---" && (git diff --stat HEAD 2>/dev/null || git diff --stat)',
      params.cwd
    );
    if (params.directory && gitRes.exitCode) sections.push('Git status unavailable.');
    const gitText = (gitRes.stdout || '').trim();
    const cleanedGit = gitText
      .split('\n')
      .filter((line) => line.trim() !== '---DIFFSTAT---')
      .join('\n')
      .trim();
    if (cleanedGit) {
      sections.push(`Workspace git status & diffstat:\n${cleanedGit.slice(0, 900)}`);
    }
  } catch {
    if (params.directory) sections.push('Git status unavailable.');
  }

  if (params.workers.length > 0) {
    const workerLines = params.workers
      .slice(0, 8)
      .map(
        (w) =>
          `- ${w.herdr_id} (${w.role}, ${w.provider}/${w.model}, ${w.status}): ${(w.summary || '').slice(0, 120)}`
      )
      .join('\n');
    const heading = params.workersStopped
      ? 'Worker agents stopped when the session was archived (no longer running; delegate again if needed)'
      : 'Active worker agents in this session';
    sections.push(`${heading}:\n${workerLines}`);
  }

  if (params.oldLead?.herdr_id) {
    const rawOut = await herdr.readTerminalText(params.oldLead.herdr_id, 100);
    const cleaned = stripAnsiForHandoff(rawOut);
    if (cleaned.length >= 20) {
      const tail = cleaned.length > 2200 ? `...\n${cleaned.slice(-2200)}` : cleaned;
      sections.push(
        `Recent terminal output from previous lead ${params.oldLead.provider}/${params.oldLead.model} (${params.oldLead.herdr_id}):\n${tail}`
      );
    }
  }

  if (sections.length === 0) return undefined;

  const fromLabel = params.oldLead
    ? `${params.oldLead.provider}/${params.oldLead.model} (${params.oldLead.herdr_id})`
    : 'previous lead';

  return [
    `[Lead Handoff from ${fromLabel} in session "${params.sessionTitle}"]`,
    'You are taking over as the Main Lead orchestrator for this session. Review the context below and briefly confirm you are ready to continue (do not repeat the context verbatim).',
    '',
    ...sections.flatMap((s) => [s, '']),
  ]
    .join('\n')
    .trim();
}

/** Saves the lead's context. Call while its terminal still exists, so the output can be read. */
async function captureSessionHandoff(sess: SessionRecord): Promise<void> {
  const project = projectForSession(sess);
  if (!project && usesVault(sess)) return;
  const domain = sessionScope(sess)?.domain;
  try {
    const { nodes } = db.listSessionAgents(sess.id, { includeParked: true });
    const oldLead = nodes.find((n) => n.role === 'orchestrator');
    // Addresses can be placeholders or reused, so read only a terminal labelled as this session's.
    // `hc get` is used because `hc ls` can omit labels.
    const found = oldLead
      ? await herdr.getTerminal(oldLead.herdr_id, { timeout: 2000, inspectPrompt: false })
      : null;
    const terminal = found?.labels?.session === sess.id &&
      (found.labels.domain === undefined || found.labels.domain === domain) ? found : undefined;
    // A dead lead has no output to read, so do not replace context saved earlier.
    if (db.getSessionHandoff(sess.id) && terminal?.state !== 'live') return;
    const prompt = await buildLeadHandoffPrompt({
      sessionTitle: sess.title,
      oldLead: terminal ? oldLead : undefined,
      project,
      cwd: sess.worktree_path || project?.path || '',
      workers: nodes.filter((n) => n.role !== 'orchestrator' && n.role !== 'orchestrator-parked'),
      workersStopped: true,
      directory: sess.workspace_mode === 'directory',
    });
    if (prompt) db.saveSessionHandoff(sess.id, prompt);
  } catch (err) {
    app.log.warn({ err, sessionId: sess.id }, 'Could not save the lead context');
  }
}

/** Archiving killed every agent, so drop their records. The lead's record stays to be respawned. */
async function resetStoppedAgents(sess: SessionRecord): Promise<void> {
  // Sessions archived before contexts were saved still have their agent records to describe.
  if (!db.getSessionHandoff(sess.id)) await captureSessionHandoff(sess);
  for (const node of db.listSessionAgents(sess.id, { includeParked: true }).nodes) {
    if (node.role !== 'orchestrator') db.deleteAgentRun(node.id);
  }
}

async function cleanupSessionProcesses(sessionId: string): Promise<void> {
  stopSubagentWatches(sessionId);
  db.revokeSessionMcps(sessionId);
  terminals.closeSession(sessionId);
  const { nodes } = db.listSessionAgents(sessionId, { includeParked: true });
  const addrs = new Set<string>(nodes.map((n) => n.herdr_id).filter(Boolean));
  try {
    const hcTerms = await herdr.listTerminals(true);
    for (const term of hcTerms) {
      if (term.labels?.session === sessionId) addrs.add(term.address);
    }
  } catch {
    // best-effort
  }
  await Promise.allSettled(
    Array.from(addrs).map(async (addr) => {
      await herdr.killTerminal(addr);
      await herdr.removeTerminal(addr);
    })
  );
}

async function syncHcTerminalToSession(raw: HcTerminalInfo): Promise<void> {
  const term = markLostAgent(raw);
  const sessionId =
    term.labels?.session ||
    (term.parent ? db.findAgentByHerdrId(term.parent)?.session_id : undefined);
  if (!sessionId) return;
  const sess = db.getSession(sessionId);
  if (!sess) return;

  const { nodes, edges } = db.listSessionAgents(sessionId, { includeParked: true });
  const existing = nodes.find((n) => n.herdr_id === term.address);
  if (!existing && term.reason === 'lost') return;
  const inferred = inferProviderFromArgv(term.argv, term.labels);
  const rawStatus = mapHcTerminalStatus(term);
  // For interactive CLIs without herdr-core status hooks (e.g. opencode), preserve 'done' once completed.
  const status =
    !term.status && term.state === 'live' && existing?.status === 'done'
      ? 'done'
      : rawStatus;
  const parentNode = term.parent ? nodes.find((n) => n.herdr_id === term.parent) : undefined;
  const summary = wasTerminated(term) ? TERMINATED_SUMMARY :
    term.status?.msg ||
    term.title ||
    (term.state === 'finished'
      ? `Finished (exit ${term.exit_code ?? 0})`
      : `Live hc PTY (${inferred.provider}/${inferred.model})`);

  const runId = existing?.id || `${sessionId}:${term.address}`;
  const node = db.upsertAgentRun({
    id: runId,
    sessionId,
    herdrId: term.address,
    parentAgentId: existing ? existing.parent_agent_id : parentNode?.id || null,
    name: existing?.name || inferred.name,
    role: existing?.role || inferred.role,
    provider: existing?.provider || inferred.provider,
    model: existing?.model || inferred.model,
    effort: existing?.effort ?? inferred.effort,
    status,
    summary,
  });

  // Keep parked leads updated in DB silently without adding them to the active UI pane list.
  if (node.role === 'orchestrator-parked') {
    return;
  }

  if (!existing) {
    let edge = undefined;
    if (parentNode && !edges.some((e) => e.to_agent_id === runId)) {
      edge = db.addAgentEdge({
        id: `edge-${crypto.randomUUID().slice(0, 8)}`,
        sessionId,
        fromAgentId: parentNode.id,
        toAgentId: runId,
        edgeType: 'spawn',
        label: `Spawn ${inferred.role}`,
      });
    }
    emitEvent('agent:spawned', { sessionId, node, edge });
  } else if (existing.status !== node.status || existing.summary !== node.summary) {
    emitEvent('agent:updated', { sessionId, node: { ...node, hc_state: hcStateOf(term) } });
  }
}

/** Agents recorded as busy whose terminal hc no longer has. Only call with a complete snapshot from hc. */
function reconcileMissingAgents(terminals: HcTerminalInfo[]): void {
  const known = new Set(terminals.map(t => t.address));
  for (const agent of db.listAllActiveAgents()) {
    // An address on another hc machine is absent when that machine is unreachable, which proves nothing.
    if (known.has(agent.herdr_id) || agent.herdr_id.includes('/')) continue;
    if (agent.status !== 'working' && agent.status !== 'blocked') continue;
    // The agent may have been spawned after the snapshot was taken.
    if (Date.now() - Date.parse(`${agent.updated_at.replace(' ', 'T')}Z`) < 15_000) continue;
    const node = db.upsertAgentRun({
      id: agent.id, sessionId: agent.session_id, herdrId: agent.herdr_id, parentAgentId: agent.parent_agent_id,
      name: agent.name, role: agent.role, provider: agent.provider, model: agent.model, effort: agent.effort,
      status: 'done', summary: TERMINATED_SUMMARY,
    });
    emitEvent('agent:updated', { sessionId: agent.session_id, node: { ...node, hc_state: 'missing' } });
  }
}

// Addresses (including the new-session placeholder t1) can be reused across sessions.
async function ownedTerminal(sessionId: string, address: string) {
  const term = await herdr.getTerminal(address, { timeout: 5000, inspectPrompt: false });
  return term?.address === address && term.labels?.session === sessionId ? term : null;
}

async function retireTerminal(sessionId: string, address: string) {
  if (!await ownedTerminal(sessionId, address)) {
    app.log.warn({ sessionId, address }, 'Skipped terminal retirement because ownership could not be verified');
    return;
  }
  await herdr.killTerminal(address);
  await herdr.removeTerminal(address);
}

async function liveSessionLeads(sess: SessionRecord, nodes: AgentRunRecord[]) {
  // `hc ls` carries no labels. Sessions that must prove ownership read them with `hc get`.
  const verify = isRemoteSession(sess) || !usesVault(sess);
  const listed = await herdr.listTerminals(false, verify);
  if (!verify) return listed;
  const recorded = new Set(nodes.filter(n => !n.parent_agent_id || n.role === 'orchestrator-parked').map(n => n.herdr_id));
  const candidates = listed.filter(t => t.state === 'live' && (recorded.has(t.address) ||
    (t.labels?.session === sess.id && t.labels.role === 'orchestrator')));
  const verified = await Promise.all(candidates.map(async t => {
    const term = await herdr.getTerminal(t.address, { timeout: 5000, inspectPrompt: false });
    if (!term || term.address !== t.address) {
      throw new DirectoryError('directory_changed', 'Could not verify lead terminal. Retry before switching agents.');
    }
    return term;
  }));
  return verified.filter(t => t.labels?.session === sess.id && t.state === 'live');
}

const STOPPED_DURING_SPAWN = 'Agents were blocked or the session closed while the agent started.';

/** A spawn takes seconds: a terminal that arrives after a lock, archive or delete is stopped. */
async function spawnUnlessStopped(sessionId: string, spawn: () => ReturnType<typeof herdr.spawnInteractiveAgent>):
    ReturnType<typeof herdr.spawnInteractiveAgent> {
  const spawned = await spawn();
  if (spawned.simulated || (!agentsBlocked && db.getSession(sessionId)?.status === 'active')) return spawned;
  spawned.mcp?.cleanup();
  await herdr.killTerminal(spawned.herdrId);
  await herdr.removeTerminal(spawned.herdrId);
  return { herdrId: spawned.herdrId, simulated: true, output: STOPPED_DURING_SPAWN };
}

async function ensureSessionLeadTerminal(
  sessionId: string,
  opts?: { bypassPermissions?: boolean; permissionMode?: PermissionMode }
): Promise<string | null> {
  const inflight = ensureLeadInFlight.get(sessionId);
  if (inflight) return inflight;

  const task = withSessionTransition(sessionId, async () => {
    const sess = db.getSession(sessionId);
    if (!sess || sess.status !== 'active' || agentsBlocked) return null;
    const project = projectForSession(sess);
    if (!project && sess.workspace_mode === 'directory') throw new DirectoryError('machine_changed');
    if (!project) return null;

    const { nodes: allNodes } = db.listSessionAgents(sessionId, { includeParked: true });
    const liveTerms = await liveSessionLeads(sess, allNodes);
    const parkedHerdrIds = new Set(
      allNodes.filter((n) => n.role === 'orchestrator-parked').map((n) => n.herdr_id)
    );
    const nodes = allNodes.filter((n) => n.role !== 'orchestrator-parked');
    const lead = nodes.find((n) => n.role === 'orchestrator' || !n.parent_agent_id) || nodes[0];

    // Opening a session must not stop a pre-migration lead. Keep its row for explicit restart.
    if (liveTerms.some(t => !parkedHerdrIds.has(t.address) && wrongLaunchFolder(sess, t) &&
        (t.address === lead?.herdr_id || t.labels?.role === 'orchestrator'))) return null;

    // 1. Check if current lead herdr_id is already live in hc
    // New sessions carry a placeholder address ('t1') that may belong to another session's PTY.
    if (
      lead &&
      liveTerms.some(
        (t) =>
          t.address === lead.herdr_id &&
          t.state === 'live' &&
          ((usesVault(sess) && !t.labels?.session) || t.labels?.session === sessionId)
      )
    ) {
      return lead.herdr_id;
    }

    // 2. Check if any live non-parked hc terminal is already labeled as this session's orchestrator
    const labeledLead = liveTerms.find(
      (t) =>
        t.state === 'live' &&
        !parkedHerdrIds.has(t.address) &&
        t.labels?.session === sessionId &&
        t.labels?.role === 'orchestrator'
    );
    if (labeledLead) {
      if (lead && lead.herdr_id !== labeledLead.address) {
        db.deleteAgentRun(lead.id);
      }
      const inferred = inferProviderFromArgv(labeledLead.argv, labeledLead.labels);
      const node = db.upsertAgentRun({
        id: `${sessionId}:${labeledLead.address}`,
        sessionId,
        herdrId: labeledLead.address,
        parentAgentId: null,
        name: lead?.name || 'Main Lead',
        role: 'orchestrator',
        provider: lead?.provider || inferred.provider,
        model: lead?.model || inferred.model,
        effort: lead?.effort ?? inferred.effort,
        status: mapHcTerminalStatus(labeledLead),
        summary: `Attached to live hc PTY ${labeledLead.address}`,
      });
      emitEvent('session:agents:refresh', { sessionId, lead: node });
      return labeledLead.address;
    }

    // Opening a session must not silently replace a lead that died with its context, e.g. in a reboot.
    // The web app reports it and offers Restart agent.
    if (lead && (await ownedTerminal(sessionId, lead.herdr_id))?.reason === 'lost') return null;

    // 3. Spawn a real hc PTY for this session's lead
    const { provider, model } = resolveLead(sessionScope(sess)?.domain ?? 'WORK', lead && {
      provider: lead.provider, model: lead.model || router.getConfig().defaultOrchestrator.model,
    }, excludedProvider(sess));
    const handoff = db.getSessionHandoff(sessionId);
    const preparedMcp = buildMcpLaunch({ sessionId, provider, role: 'orchestrator' }, mcpLaunches);
    const spawned = await spawnUnlessStopped(sessionId, async () => herdr.spawnInteractiveAgent({
      preparedMcp,
      task: handoff ? `${(await buildLeadDelegationBrief(sessionId, preparedMcp.header)).interactive}\n\n${handoff}` : undefined,
      provider,
      model,
      effort: lead?.effort ?? undefined,
      cwd: agentCwd(sess),
      sessionId,
      sessionTitle: sess.title,
      role: 'orchestrator',
      name: lead?.name || 'Main Lead',
      bypassPermissions: Boolean(opts?.bypassPermissions),
      permissionMode: opts?.permissionMode,
      addDirs: sessionVaultDirs(sessionId),
    }));
    if (spawned.output === STOPPED_DURING_SPAWN) return null;

    if (isRemoteSession(sess) && spawned.simulated) throw new Error(spawned.output);
    if (lead && lead.herdr_id !== spawned.herdrId) {
      db.deleteAgentRun(lead.id);
    }

    const node = db.upsertAgentRun({
      id: `${sessionId}:${spawned.herdrId}`,
      sessionId,
      herdrId: spawned.herdrId,
      parentAgentId: null,
      name: lead?.name || 'Main Lead',
      role: 'orchestrator',
      provider,
      model,
      effort: lead?.effort,
      status: spawned.simulated ? 'error' : 'idle',
      summary: spawned.output,
    });
    spawned.mcp?.bind(node);
    briefedAgents.delete(node.id);
    if (handoff && !spawned.simulated) {
      briefedAgents.add(node.id);
      sentRouting.set(node.id, delegationPolicy(sessionId));
      db.deleteSessionHandoff(sessionId);
    }
    emitEvent('session:agents:refresh', { sessionId, lead: node });
    return spawned.herdrId;
  }).finally(() => {
    ensureLeadInFlight.delete(sessionId);
  });

  ensureLeadInFlight.set(sessionId, task);
  return task;
}

usageLimits.startBackgroundPolling();

if (db.listSessions().length === 0) {
  const firstProj = Array.from(projectsById.values())[0];
  const defOrch = firstProj && defaultLeadFor(firstProj.domain);
  if (firstProj && defOrch) {
    const sess = db.createSession({
      id: 'sess-default',
      title: `Session · ${firstProj.name}`,
      projectId: firstProj.id,
      projectDomain: firstProj.domain,
      worktreeEnabled: worktreeByDefault,
      worktreeBranch: worktreeByDefault ? `wt/sess-default-${firstProj.name}` : 'main',
      worktreePath: firstProj.path,
    });
    db.upsertAgentRun({
      id: `${sess.id}:t1`,
      sessionId: sess.id,
      herdrId: 't1',
      parentAgentId: null,
      name: 'Main Lead',
      role: 'orchestrator',
      provider: defOrch.provider,
      model: defOrch.model,
      status: 'idle',
      summary: 'Ready.',
    });
  }
}

const app = Fastify({
  // Fastify's own request fields, with plugin asset tokens removed from the address.
  logger: { serializers: { req: (req: FastifyRequest) => ({
    method: req.method, url: redactAssetToken(req.url), host: req.host,
    remoteAddress: req.ip, remotePort: req.socket?.remotePort,
  }) } },
  bodyLimit: 64 * 1024 * 1024,
  // Vault note ids contain `/` and arrive URL-encoded in one segment.
  routerOptions: { maxParamLength: 1024 },
});
await app.register(cors, () => hubCors());
await app.register(websocket);
registerPairing(app);
instructions.register(app, projectsById);
registerAuthRoutes(app);

// "Stop and block" from the lock screen: every agent terminal is killed and none can start until unlock.
let agentsBlocked = false;
const authorizeDirectory = registerSessionDirectoryRoutes(app, directories, () => agentsBlocked);
const onPtyEvent = registerPtyRoutes(app, {
  isAgent: address => !!db.findAgentByHerdrId(address),
  bridge: herdr,
  blocked: () => agentsBlocked,
  changed: () => emitEvent('pty:changed', {}),
});
const wikiJobs = new WikiJobs(db, vault, {
  runRemote,
  semanticDedup: (domain, projectId, summary) => vaultEmbeddings.findDuplicateSummary(domain, projectId, summary),
  project: id => projectsById.get(id),
  blocked: () => agentsBlocked,
  // The curator's provider and model choice is the same in every domain.
  route(complexity) {
    try {
      const resolved = router.resolveRoute({ role: WIKI_CURATOR_ROLE, complexity });
      for (const warning of resolved.warnings) app.log.warn(redactSecrets(warning));
      return resolved;
    } catch (err) {
      if (!(err instanceof RouteTargetError)) throw err;
      const message = redactSecrets(err.message);
      app.log.warn(`Wiki curator skipped. ${message}`);
      throw new VaultError(422, message);
    }
  },
  async run(target, prompt, domain, signal) {
    const provider = providerRegistry.getProvider(target.provider);
    if (!provider?.enabled) throw new CuratorError('Curator provider is unavailable');
    const openAi = provider.transport === 'openai-http'
      ? { baseUrl: provider.baseUrl ?? '', apiKey: providerSecrets.getKey(provider.id) }
      : undefined;
    const started = Date.now();
    const output = await runWikiCurator(target, `${INTERNAL_PROMPT_MARKER}\n${prompt}`, signal, buildHcEnv().PATH ?? '',
      provider.baseUrl || undefined, openAi);
    try {
      db.recordUsageEvent({
        role: WIKI_CURATOR_ROLE, provider: target.provider, model: target.model, domain,
        inputTokens: estimateTokens(prompt), outputTokens: estimateTokens(output),
        costUsd: 0, durationMs: Date.now() - started,
      });
    } catch {
      app.log.warn('Could not record curator usage');
    }
    return output;
  },
  changed: () => emitEvent('vault:wiki-jobs', {}),
  log: message => app.log.warn(message),
});

const wikiSessionSources = { db, herdr, workspace, transcriptResolver, cleanTerminal: stripAnsiForHandoff };

async function stageSessionWiki(session: SessionRecord, event: WikiSessionEvent): Promise<void> {
  const project = projectForSession(session);
  if (!project || (session.project_domain && session.project_domain !== project.domain)) {
    wikiJobs.stageSession(session, event);
    return;
  }
  if (!session.project_domain) {
    pinLegacySessionDomain.run(project.domain, project.id);
    session.project_domain = project.domain;
  }
  let capture: SessionCapture;
  try {
    capture = await copyWikiSession(wikiSessionSources, session, project, event);
  } catch (err) {
    if (event.action === 'delete') throw err;
    capture = {
      failed: true,
      snapshot: { domain: project.domain, projectId: project.id, event, evidence: [],
        partial: ['Session context could not be read'] },
    };
  }
  wikiJobs.stageSession(session, event, capture);
}

async function pastWikiSessions(domain: DomainName, projectId: string, copiedSessions: ReadonlySet<string>) {
  const project = projectsById.get(projectId);
  if (!project || project.domain !== domain) return { evidence: [], partial: [] };
  const sessions = db.listSessions().filter(session => session.status === 'archived' &&
    usesVault(session) && session.project_id === projectId && session.project_domain === domain && !copiedSessions.has(session.id));
  // Keep the manual trigger bounded on first fill. Older records can still contribute their project notes.
  const selected = sessions.slice(0, 4).reverse();
  const copies = await Promise.all(selected.map(session => copyWikiSession(wikiSessionSources, session, project, {
    action: 'archive', sessionId: session.id, title: session.title, capturedAt: new Date().toISOString(),
  })));
  const indexed = sessions.slice(4).reverse().flatMap(session => [
    ...wikiWorkerEvidence(db.listSessionAgents(session.id, { includeParked: true }).nodes),
    ...wikiNoteEvidence(db, { domain, projectId, sessionId: session.id }),
  ].map(item => ({ ...item, source: `${session.title} · ${item.source}` })));
  return {
    evidence: [...indexed, ...copies.flatMap(({ snapshot }) => snapshot.evidence.map(item => ({
      ...item, source: `${snapshot.event.title} · ${item.source}`,
    })))],
    partial: [
      ...copies.flatMap(({ snapshot }) => snapshot.partial),
      ...(sessions.length > selected.length ? ['Older sessions were filled from indexed notes and worker summaries'] : []),
    ],
  };
}

const sessionTransitions = new Map<string, Promise<unknown>>();
function withSessionTransition<T>(id: string, transition: () => Promise<T>): Promise<T> {
  // Keep concurrent archive, restore and delete requests from copying or cleaning up the same session.
  const task = (sessionTransitions.get(id) ?? Promise.resolve()).catch(() => {}).then(transition);
  sessionTransitions.set(id, task);
  return task.finally(() => {
    if (sessionTransitions.get(id) === task) sessionTransitions.delete(id);
  });
}

async function stopAllAgents(): Promise<string[]> {
  const active = db.listSessions().filter((s) => s.status !== 'archived');
  await Promise.allSettled(active.map((s) => cleanupSessionProcesses(s.id)));
  app.log.info({ sessions: active.length }, 'Agents stopped and blocked from the lock screen');
  emitEvent('lock:agents-blocked', { blocked: true, sessions: active.map((s) => s.id) });
  return active.map((s) => s.id);
}

app.get('/api/lock/agents-blocked', async () => ({ blocked: agentsBlocked }));

app.post('/api/lock/agents-blocked', async () => {
  agentsBlocked = true;
  wikiJobs.pause();
  automationService?.onLock();
  emitEvent('vault:wiki-jobs', {});
  return { blocked: true, stopped: await stopAllAgents() };
});

app.delete('/api/lock/agents-blocked', async () => {
  if (agentsBlocked) emitEvent('lock:agents-blocked', { blocked: false, sessions: [] });
  agentsBlocked = false;
  emitEvent('vault:wiki-jobs', {});
  void wikiJobs.poll();
  automationService?.onUnlock();
  return { blocked: false };
});

app.post<{ Body?: { sessionId?: string; dryRun?: boolean; includeUnlabeled?: boolean; includePtys?: boolean } }>(
  '/api/admin/cleanup-agents',
  async (req, reply) => {
    const body = req.body ?? {};
    if (body.sessionId !== undefined && (typeof body.sessionId !== 'string' || !body.sessionId.trim())) {
      return reply.code(400).send({ error: 'sessionId must be a non-empty string' });
    }
    const summary = await cleanupAllAgentsAndTasks(
      {
        db, terminals, automationService: automationService ?? undefined, wikiJobs, emitEvent, log: app.log,
        herdr: {
          listTerminals: () => hcRpc.terminalList(),
          killTerminal: address => herdr.killTerminal(address),
          removeTerminal: address => herdr.removeTerminal(address),
        },
      },
      {
        sessionId: body.sessionId?.trim(),
        dryRun: Boolean(body.dryRun),
        includeUnlabeled: body.includeUnlabeled ?? true,
        includePtys: body.includePtys === true,
      }
    );
    if (!summary.dryRun) {
      emitEvent('vault:wiki-jobs', {});
      emitEvent('sessions:changed', { reason: 'host-cleanup' });
    }
    return { ok: summary.errors.length === 0, summary };
  }
);

app.get('/api/notifications', async () => ({ quietHours: discord.quietHours, configured: discord.configured }));
app.post('/api/notifications/brief', async (request, reply) => {
  const body = request.body as { title?: string; summary?: string; topicId?: string; source?: string; domain?: string } | null;
  if (!body || typeof body.summary !== 'string' || !body.summary.trim() || body.summary.length > 8000) {
    return reply.code(400).send({ error: 'summary must be a non-empty string of at most 8000 characters' });
  }
  const res = await discord.postBrief({ ...body, summary: body.summary });
  if (!res.configured) return reply.code(422).send({ error: 'DISCORD_WEBHOOK_BRIEFS is not configured' });
  if (!res.ok) return reply.code(502).send({ ok: false, status: res.status });
  return reply.code(200).send({ ok: true, status: res.status });
});
app.post('/api/notifications/test', async () => discord.test());

app.get('/api/deps/status', async () => {
  const [status, checkout] = await Promise.all([
    depsManager.checkAll({ checkUpdates: true }), selfUpdateStatus(ROOT_DIR),
  ]);
  return { ...status, ...checkout };
});
app.post<{ Body: { id?: string; upgrade?: boolean; includeOptional?: boolean } }>(
  '/api/deps/install',
  async (req, reply) => {
    try {
      return await depsManager.runSetup({
        id: req.body?.id,
        upgrade: Boolean(req.body?.upgrade),
        includeOptional: Boolean(req.body?.includeOptional),
      });
    } catch (err) {
      return reply.code(400).send({ ok: false, output: (err as Error).message });
    }
  }
);
app.post('/api/deps/self-update', async () => depsManager.runSetup({ selfUpdate: true }));

app.get('/api/healthcheck', async () => depsManager.runHealthcheck({ fix: false, onboard: true }).then(discord.health));
app.post<{ Body: { installDeps?: boolean; includeOptional?: boolean; onboard?: boolean } }>(
  '/api/healthcheck/fix',
  async (req) =>
    depsManager.runHealthcheck({
      fix: true,
      installDeps: req.body?.installDeps !== false,
      includeOptional: Boolean(req.body?.includeOptional),
      onboard: Boolean(req.body?.onboard),
    }).then(discord.health)
);

app.get('/api/health', async () => ({
  ok: true,
  host: HUB_HOST,
  port: HUB_PORT,
  worktreeByDefault,
}));
/** An unreachable machine keeps what was last known about it. */
async function checkRemoteProjectDirs(): Promise<void> {
  const raw = loadJson<WorkspaceConfigFile>('config/workspaces.json', 'config/workspaces.example.json');
  await Promise.all(raw.machines.filter(m => m.type !== 'local').map(async m => {
    const paths = m.domains.flatMap(d => d.projects.map(p => p.path));
    const missing = await workspace.missingSshDirs(m.sshAlias || m.host, paths);
    if (missing) missingRemoteDirs.set(m.id, new Set(missing));
  }));
}

app.get<{ Querystring: { refresh?: string } }>('/api/workspaces', async (req) => {
  if (req.query.refresh === 'true') await checkRemoteProjectDirs();
  const ws = resolveWorkspaces();
  return { machines: ws.machines, projects: Array.from(projectsById.values()) };
});

let cachedMachineStatus: {
  fetchedAt: number;
  statuses: Record<string, { online: boolean; latencyMs?: number; error?: string }>;
} | null = null;

app.get<{ Querystring: { refresh?: string } }>('/api/workspaces/machines/status', async (req) => {
  const forceRefresh = req.query?.refresh === '1' || req.query?.refresh === 'true';
  const now = Date.now();
  if (!forceRefresh && cachedMachineStatus && now - cachedMachineStatus.fetchedAt < 30_000) {
    return { statuses: cachedMachineStatus.statuses };
  }
  const ws = resolveWorkspaces();
  const entries = await Promise.all(
    ws.machines.map(async (m) => {
      if (m.type === 'local') {
        return [m.id, { online: true, latencyMs: 0 }] as const;
      }
      const res = await workspace.pingSshMachine(m.sshAlias || m.host);
      return [m.id, res] as const;
    })
  );
  const statuses = Object.fromEntries(entries);
  cachedMachineStatus = { fetchedAt: now, statuses };
  return { statuses };
});

app.post<{ Body: { sshAlias: string; workspaceRoot?: string } }>(
  '/api/workspaces/machines/test',
  async (req, reply) => {
    const sshAlias = (req.body?.sshAlias || '').trim();
    if (!sshAlias) return reply.code(400).send({ error: 'SSH host/alias is required' });
    return workspace.testSshConnection(sshAlias, req.body?.workspaceRoot);
  }
);

app.post<{
  Body: {
    name: string;
    sshAlias: string;
    host?: string;
    workspaceRoot?: string;
    discoverProjects?: boolean;
    initialProject?: { domain: DomainName; name: string; path: string };
  };
}>('/api/workspaces/machines', async (req, reply) => {
  const name = (req.body?.name || '').trim();
  const sshAlias = (req.body?.sshAlias || '').trim();
  const host = (req.body?.host || sshAlias).trim();
  if (!name) return reply.code(400).send({ error: 'Machine name is required' });
  if (!isValidSshTarget(sshAlias)) {
    return reply.code(400).send({ error: 'Invalid SSH host/alias. Use an ~/.ssh/config alias or user@host.' });
  }

  const probe = req.body?.discoverProjects === false ? undefined
    : await workspace.testSshConnection(sshAlias, req.body?.workspaceRoot || '~/WORKSPACE');
  if (probe && !probe.ok) {
    return reply.code(422).send({
      error: probe.error || `SSH connection to ${sshAlias} failed`,
    });
  }

  const raw = loadJson<WorkspaceConfigFile>('config/workspaces.json', 'config/workspaces.example.json');
  const baseSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'remote';
  let id = baseSlug;
  let suffix = 2;
  while (raw.machines.some((m) => m.id === id)) {
    id = `${baseSlug}-${suffix++}`;
  }

  const domainMap: Record<DomainName, Array<{ id: string; name: string; path: string }>> = {
    WORK: [],
    PERSONAL: [],
    EXTRAS: [],
  };

  const addProject = (domain: DomainName, projName: string, projPath: string) => {
    const cleanName = projName.trim();
    const cleanPath = projPath.trim();
    if (!cleanName || !cleanPath) return;
    if (domainMap[domain].some((p) => p.path === cleanPath)) return;
    const pSlug = cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project';
    let projId = `${id}-${domain.toLowerCase()}-${pSlug}`;
    let n = 2;
    while (domainMap[domain].some((p) => p.id === projId)) {
      projId = `${id}-${domain.toLowerCase()}-${pSlug}-${n++}`;
    }
    domainMap[domain].push({ id: projId, name: cleanName, path: cleanPath });
  };

  if (req.body?.initialProject?.path) {
    const dom = req.body.initialProject.domain || 'PERSONAL';
    const inferredName =
      req.body.initialProject.name?.trim() ||
      req.body.initialProject.path.trim().replace(/\/+$/, '').split('/').pop() ||
      'project';
    addProject(dom, inferredName, req.body.initialProject.path);
  }

  let discoveredCount = 0;
  for (const p of probe?.discoveredProjects ?? []) {
    addProject(p.domain, p.name, p.path);
    discoveredCount += 1;
  }

  const newMachine: WorkspaceConfigFile['machines'][number] = {
    id,
    name,
    host,
    type: 'ssh',
    sshAlias,
    workspaceRoot: req.body?.workspaceRoot?.trim().replace(/\/+$/, '') || '~/WORKSPACE',
    domains: [
      { name: 'WORK', vcs: 'gitlab', allowPersonalMcps: false, projects: domainMap.WORK },
      { name: 'PERSONAL', vcs: 'github', allowPersonalMcps: true, projects: domainMap.PERSONAL },
      { name: 'EXTRAS', vcs: 'other', allowPersonalMcps: true, projects: domainMap.EXTRAS },
    ],
  };

  const nextConfig: WorkspaceConfigFile = {
    ...raw,
    machines: [...raw.machines, newMachine],
  };
  saveWorkspaces(nextConfig);

  const resolved = resolveWorkspaces();
  return {
    machine: newMachine,
    discoveredCount,
    machines: resolved.machines,
    projects: Array.from(projectsById.values()),
  };
});

app.get<{ Params: { id: string } }>(
  '/api/workspaces/machines/:id/available-projects',
  async (req, reply) => {
    const raw = loadJson<WorkspaceConfigFile>('config/workspaces.json', 'config/workspaces.example.json');
    const machine = raw.machines.find((m) => m.id === req.params.id);
    if (!machine) return reply.code(404).send({ error: 'Machine not found' });

    const resolved = resolveWorkspaces();
    const resolvedMachine = resolved.machines.find((m) => m.id === machine.id);
    const enabledPaths = new Set<string>();
    for (const d of resolvedMachine?.domains || []) {
      for (const p of d.projects) {
        enabledPaths.add(machine.type === 'local' ? path.resolve(expandHome(p.path)) : p.path.trim());
      }
    }

    const items: Array<{ domain: DomainName; name: string; path: string; enabled: boolean; isCustom?: boolean }> = [];
    const seen = new Set<string>();
    const normKey = (p: string) => (machine.type === 'local' ? path.resolve(expandHome(p)) : p.trim());

    let probeError: string | undefined;

    if (machine.type === 'local') {
      const workspaceRoot = expandHome(process.env.NIU_WORKSPACE_ROOT || '~/WORKSPACE');
      for (const dom of ['WORK', 'PERSONAL', 'EXTRAS'] as DomainName[]) {
        const domainDir = path.join(workspaceRoot, dom);
        if (!fs.existsSync(domainDir) || !fs.statSync(domainDir).isDirectory()) continue;
        const entries = fs
          .readdirSync(domainDir, { withFileTypes: true })
          .filter((ent) => ent.isDirectory() && !ent.name.startsWith('.'))
          .sort((a, b) => a.name.localeCompare(b.name));
        for (const ent of entries) {
          const p = `~/WORKSPACE/${dom}/${ent.name}`;
          const k = normKey(p);
          if (seen.has(k)) continue;
          seen.add(k);
          items.push({ domain: dom, name: ent.name, path: p, enabled: enabledPaths.has(k) });
        }
      }
    } else {
      const sshTarget = machine.sshAlias || machine.host;
      const probe = await workspace.testSshConnection(sshTarget, machine.workspaceRoot);
      if (probe.ok) {
        for (const p of probe.discoveredProjects) {
          const k = normKey(p.path);
          if (seen.has(k)) continue;
          seen.add(k);
          items.push({ domain: p.domain, name: p.name, path: p.path, enabled: enabledPaths.has(k) });
        }
      } else {
        probeError = probe.error;
      }
    }

    // Include any configured/custom projects that weren't in the workspace root scan.
    for (const d of machine.domains) {
      for (const p of d.projects) {
        const k = normKey(p.path);
        if (seen.has(k)) continue;
        seen.add(k);
        items.push({ domain: d.name, name: p.name, path: p.path, enabled: enabledPaths.has(k), isCustom: true });
      }
    }

    for (const p of machine.hiddenProjects || []) {
      const domain = machine.hiddenProjectDomains?.[p];
      if (domain && !seen.has(normKey(p))) {
        items.push({ domain, name: path.basename(p), path: p, enabled: false, isCustom: true });
      }
    }
    return { machineId: machine.id, machineName: machine.name, items, probeError };
  }
);

app.put<{
  Params: { id: string };
  Body: {
    enabledProjects: Array<{ domain: DomainName; name: string; path: string }>;
    hiddenPaths?: string[];
  };
}>('/api/workspaces/machines/:id/projects', async (req, reply) => {
  const raw = loadJson<WorkspaceConfigFile>('config/workspaces.json', 'config/workspaces.example.json');
  const machine = raw.machines.find((m) => m.id === req.params.id);
  if (!machine) return reply.code(404).send({ error: 'Machine not found' });

  // Preserve existing project IDs when paths match so existing sessions keep their project_id.
  const existingByPath = new Map<string, { id: string; name: string; path: string }>();
  const normKey = (p: string) => (machine.type === 'local' ? path.resolve(expandHome(p)) : p.trim());
  for (const d of machine.domains) {
    for (const p of d.projects) {
      existingByPath.set(normKey(p.path), p);
    }
  }

  const domainMap: Record<DomainName, Array<{ id: string; name: string; path: string }>> = {
    WORK: [],
    PERSONAL: [],
    EXTRAS: [],
  };
  const usedIds = new Set<string>();
  // A relative path would resolve against the hub's own folder and never name the intended one.
  const rooted = (p: string) => p === '~' || p.startsWith('~/') || p.startsWith('/');
  const newFolders: string[] = [];

  for (const item of req.body?.enabledProjects || []) {
    const dom: DomainName =
      item.domain === 'WORK' || item.domain === 'PERSONAL' || item.domain === 'EXTRAS' ? item.domain : 'PERSONAL';
    let cleanPath = (item.path || '').trim();
    if (!cleanPath) continue;
    // A bare name is a folder in the chosen domain of this machine's workspace.
    if (!rooted(cleanPath) && !cleanPath.includes('/') && !cleanPath.startsWith('.')) {
      cleanPath = `~/WORKSPACE/${dom}/${cleanPath}`;
      if (machine.type === 'local') {
        newFolders.push(path.join(expandHome(process.env.NIU_WORKSPACE_ROOT || '~/WORKSPACE'), dom, path.basename(cleanPath)));
        cleanPath = newFolders[newFolders.length - 1];
      }
    }
    if (!rooted(cleanPath)) {
      // Entries saved by earlier versions are dropped rather than blocking the save.
      if (existingByPath.has(normKey(cleanPath))) continue;
      return reply.code(400).send({ error: `Use a folder name, ~/path or /path, not "${cleanPath}".` });
    }
    if (machine.type === 'local' && !existingByPath.has(normKey(cleanPath)) && !newFolders.includes(cleanPath) &&
        !fs.existsSync(expandHome(cleanPath))) {
      return reply.code(400).send({ error: `Folder not found: ${cleanPath}` });
    }
    const prev = existingByPath.get(normKey(cleanPath));
    const cleanName =
      (item.name || '').trim() || prev?.name || cleanPath.replace(/\/+$/, '').split('/').pop() || 'project';
    let projId = prev?.id || `${machine.id}-${dom.toLowerCase()}-${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project'}`;
    let n = 2;
    while (usedIds.has(projId)) {
      projId = `${projId}-${n++}`;
    }
    usedIds.add(projId);
    domainMap[dom].push({ id: projId, name: cleanName, path: cleanPath });
  }

  // An offline scan or a legacy hidden path can be missing from the form.
  // Only discard its isolation metadata when explicitly enabled again.
  const enabled = new Set(Object.values(domainMap).flat().map(p => normKey(p.path)));
  const hiddenProjects = Array.from(new Set([
    ...(machine.hiddenProjects || []), ...(req.body?.hiddenPaths || []),
  ].map(p => p.trim()).filter(p => rooted(p) && !enabled.has(normKey(p)))));

  const updatedMachine: WorkspaceConfigFile['machines'][number] = {
    ...machine,
    hiddenProjects,
    hiddenProjectDomains: hiddenProjectDomains(machine, hiddenProjects),
    domains: [
      { name: 'WORK', vcs: 'gitlab', allowPersonalMcps: false, projects: domainMap.WORK },
      { name: 'PERSONAL', vcs: 'github', allowPersonalMcps: true, projects: domainMap.PERSONAL },
      { name: 'EXTRAS', vcs: 'other', allowPersonalMcps: true, projects: domainMap.EXTRAS },
    ],
  };

  const nextConfig: WorkspaceConfigFile = {
    ...raw,
    machines: raw.machines.map((m) => (m.id === machine.id ? updatedMachine : m)),
  };
  // Created only once the whole request has been accepted.
  for (const folder of newFolders) fs.mkdirSync(folder, { recursive: true });
  saveWorkspaces(nextConfig);

  const resolved = resolveWorkspaces();
  return {
    ok: true,
    machines: resolved.machines,
    projects: Array.from(projectsById.values()),
  };
});

app.post<{ Params: { id: string }; Body?: { workspaceRoot?: string } }>(
  '/api/workspaces/machines/:id/refresh',
  async (req, reply) => {
    const raw = loadJson<WorkspaceConfigFile>('config/workspaces.json', 'config/workspaces.example.json');
    const machine = raw.machines.find((m) => m.id === req.params.id);
    if (!machine) return reply.code(404).send({ error: 'Machine not found' });

    if (machine.type === 'local') {
      const resolved = resolveWorkspaces();
      return {
        ok: true,
        discoveredCount:
          resolved.machines
            .find((m) => m.id === machine.id)
            ?.domains.reduce((sum, d) => sum + d.projects.length, 0) ?? 0,
        machines: resolved.machines,
        projects: Array.from(projectsById.values()),
      };
    }

    const sshTarget = machine.sshAlias || machine.host;
    const probe = await workspace.testSshConnection(sshTarget, req.body?.workspaceRoot || machine.workspaceRoot);
    if (!probe.ok) {
      return reply.code(502).send({ error: probe.error || `Could not connect to ${sshTarget}` });
    }

    // The file may have changed during the probe.
    const latest = loadJson<WorkspaceConfigFile>('config/workspaces.json', 'config/workspaces.example.json');
    const current = latest.machines.find((m) => m.id === req.params.id);
    if (!current) return reply.code(404).send({ error: 'Machine not found' });

    const byDomain = new Map<DomainName, Array<{ id: string; name: string; path: string }>>();
    for (const d of current.domains) {
      byDomain.set(d.name, [...d.projects]);
    }
    for (const dom of ['WORK', 'PERSONAL', 'EXTRAS'] as DomainName[]) {
      if (!byDomain.has(dom)) byDomain.set(dom, []);
    }

    let added = 0;
    for (const p of probe.discoveredProjects) {
      if (current.hiddenProjects?.includes(p.path)) continue;
      const list = byDomain.get(p.domain)!;
      if (list.some((existing) => existing.path === p.path)) continue;
      const pSlug = p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project';
      let projId = `${current.id}-${p.domain.toLowerCase()}-${pSlug}`;
      let n = 2;
      while (list.some((existing) => existing.id === projId)) {
        projId = `${current.id}-${p.domain.toLowerCase()}-${pSlug}-${n++}`;
      }
      list.push({ id: projId, name: p.name, path: p.path });
      added += 1;
    }

    const updatedMachine: WorkspaceConfigFile['machines'][number] = {
      ...current,
      workspaceRoot: req.body?.workspaceRoot?.trim().replace(/\/+$/, '') || current.workspaceRoot,
      domains: [
        { name: 'WORK', vcs: 'gitlab', allowPersonalMcps: false, projects: byDomain.get('WORK') || [] },
        { name: 'PERSONAL', vcs: 'github', allowPersonalMcps: true, projects: byDomain.get('PERSONAL') || [] },
        { name: 'EXTRAS', vcs: 'other', allowPersonalMcps: true, projects: byDomain.get('EXTRAS') || [] },
      ],
    };

    const nextConfig: WorkspaceConfigFile = {
      ...latest,
      machines: latest.machines.map((m) => (m.id === current.id ? updatedMachine : m)),
    };
    saveWorkspaces(nextConfig);

    const resolved = resolveWorkspaces();
    return {
      ok: true,
      hostname: probe.hostname,
      discoveredCount: probe.discoveredProjects.length,
      addedCount: added,
      machines: resolved.machines,
      projects: Array.from(projectsById.values()),
    };
  }
);

app.delete<{ Params: { id: string } }>('/api/workspaces/machines/:id', async (req, reply) => {
  const raw = loadJson<WorkspaceConfigFile>('config/workspaces.json', 'config/workspaces.example.json');
  const existing = raw.machines.find((m) => m.id === req.params.id);
  if (!existing) return reply.code(404).send({ error: 'Machine not found' });
  if (existing.type === 'local') {
    return reply.code(400).send({ error: 'Cannot remove the local hub machine' });
  }

  const nextConfig: WorkspaceConfigFile = {
    ...raw,
    machines: raw.machines.filter((m) => m.id !== req.params.id),
  };
  saveWorkspaces(nextConfig);

  const resolved = resolveWorkspaces();
  return {
    ok: true,
    machines: resolved.machines,
    projects: Array.from(projectsById.values()),
  };
});

app.get('/api/settings/worktree', async () => ({ worktreeByDefault }));
app.put<{ Body: { worktreeByDefault: boolean } }>('/api/settings/worktree', async (req) => {
  worktreeByDefault = Boolean(req.body.worktreeByDefault);
  return { worktreeByDefault };
});

app.get<{ Querystring: { domain?: DomainName } }>('/api/routing', async (req) => {
  const routing = router.getConfig();
  return {
    routing,
    problems: providerRegistry.getRoutingProblems(routing, req.query.domain),
    info: providerRegistry.getRoutingInfo(routing, req.query.domain),
  };
});

app.get<{ Querystring: { enabled?: string; provider?: string; domain?: DomainName } }>('/api/models', async (req) => {
  const { enabled, provider, domain } = req.query;
  return { providers: providerRegistry.getModelCatalog({ enabled: enabled === 'true', provider, domain }) };
});

app.get<{ Querystring: { format?: string; domain?: DomainName; includeModels?: string } }>('/api/routing/export', async (req, reply) => {
  const { format = 'markdown', domain, includeModels } = req.query;
  if (format !== 'markdown' && format !== 'json') {
    return reply.code(400).send({ error: 'format must be markdown or json' });
  }
  const routing = providerRegistry.normalizeRoutingModels(router.getConfig());
  const models = includeModels === 'false' ? undefined : routingExportModels(providerRegistry.getEnabledRoutingModels(domain));
  if (format === 'json') return { routing, models };
  return reply.type('text/markdown; charset=utf-8').send(exportRoutingMarkdown(routing, models));
});

async function getExhaustedProviders(): Promise<Set<ProviderId>> {
  const exhausted = new Set<ProviderId>();
  try {
    const snapshots = await usageLimits.getLimits(false);
    for (const snap of snapshots) {
      if (!snap.cached && nearQuota(snap)) {
        exhausted.add(snap.provider);
      }
    }
  } catch {
    // best-effort
  }
  return exhausted;
}

app.post<{
  Querystring: { domain?: DomainName };
  Body: {
    role?: string;
    taskType?: string;
    task?: string;
    complexity?: TaskComplexity;
    provider?: ProviderId;
    model?: string;
    effort?: string;
  };
}>('/api/routing/resolve', async (req, reply) => {
  const exhaustedProviders = await getExhaustedProviders();
  try {
    const resolved = router.resolveRoute({
      role: req.body?.role,
      taskType: req.body?.taskType,
      task: req.body?.task,
      complexity: req.body?.complexity,
      provider: req.body?.provider,
      model: req.body?.model,
      effort: req.body?.effort,
      domain: req.query.domain,
      exhaustedProviders,
    });
    return { resolved, exhaustedProviders: Array.from(exhaustedProviders) };
  } catch (err) {
    if (!(err instanceof RouteTargetError)) throw err;
    return reply.code(422).send(err.toResponse());
  }
});

app.get<{ Querystring: { sessionId?: string } }>('/api/routing/policy', async (req) => {
  const sid = req.query?.sessionId || '<session-id>';
  return { policy: delegationPolicy(sid) };
});

app.get<{ Querystring: { check?: string } }>('/api/providers', async (req) => {
  if (req.query?.check === '1' || req.query?.check === 'true') {
    await providerRegistry.checkAll();
  }
  return providerRegistry.getState();
});

app.post<{ Body: { ids?: string[] } }>('/api/providers/check', async (req) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : undefined;
  return providerRegistry.checkAll(ids);
});

app.post<{ Body: RegisterProviderInput }>('/api/providers', async (req, reply) => {
  const res = providerRegistry.registerProvider(req.body || ({} as RegisterProviderInput));
  if (!res.ok) return reply.code(res.code).send({ error: res.error });
  await providerRegistry.checkAll([res.provider.id]);
  const state = providerRegistry.getState();
  const provider = state.providers.find((p) => p.id === res.provider.id) || res.provider;
  return reply.code(201).send({ provider, providers: state.providers });
});

app.patch<{ Params: { id: string }; Body: ProviderPatch }>(
  '/api/providers/:id',
  async (req, reply) => {
    if (req.body && Object.hasOwn(req.body, 'apiKey')) {
      return reply.code(400).send({ error: 'Use PUT /api/providers/:id/secret to configure API keys.' });
    }
    const updated = providerRegistry.updateProvider(req.params.id, req.body || {});
    if (!updated) return reply.code(404).send({ error: 'Provider not found' });
    if (!updated.ok) {
      return reply.code(updated.code).send(updated.code === 409
        ? { error: updated.error, with: updated.with }
        : { error: updated.error });
    }
    if (typeof req.body?.baseUrl === 'string' || typeof req.body?.command === 'string') {
      await providerRegistry.checkAll([updated.provider.id]);
    }
    const state = providerRegistry.getState();
    const provider = state.providers.find((p) => p.id === updated.provider.id) || updated.provider;
    return { provider, providers: state.providers };
  }
);

app.put<{ Params: { id: string }; Body: { apiKey?: unknown } }>(
  '/api/providers/:id/secret',
  async (req, reply) => {
    const provider = providerRegistry.getProvider(req.params.id);
    if (!provider) return reply.code(404).send({ error: 'Provider not found' });
    if (provider.transport === 'cli') {
      return reply.code(400).send({ error: 'CLI providers do not support API keys.' });
    }
    const raw = req.body?.apiKey;
    if (typeof raw !== 'string') {
      return reply.code(400).send({ error: 'apiKey must be a non-empty string.' });
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      return reply.code(400).send({ error: 'apiKey must not be empty.' });
    }
    if (trimmed.length > 4096) {
      return reply.code(400).send({ error: 'apiKey exceeds maximum length of 4096 characters.' });
    }
    if (/[\r\n\x00-\x1f\x7f]/.test(trimmed)) {
      return reply.code(400).send({ error: 'apiKey must not contain control characters or newlines.' });
    }
    providerSecrets.setKey(provider.id, trimmed);
    await providerRegistry.checkAll([provider.id]);
    const state = providerRegistry.getState();
    const updated = state.providers.find((p) => p.id === provider.id) || providerRegistry.getProvider(provider.id);
    return { provider: updated, providers: state.providers };
  }
);

app.delete<{ Params: { id: string } }>(
  '/api/providers/:id/secret',
  async (req, reply) => {
    const provider = providerRegistry.getProvider(req.params.id);
    if (!provider) return reply.code(404).send({ error: 'Provider not found' });
    providerSecrets.deleteKey(provider.id);
    await providerRegistry.checkAll([provider.id]);
    const state = providerRegistry.getState();
    const updated = state.providers.find((p) => p.id === provider.id) || providerRegistry.getProvider(provider.id);
    return { provider: updated, providers: state.providers };
  }
);

/** Live sign-in terminal per provider id, so only terminals opened here can be closed here. */
const loginTerminals = new Map<string, string>();

async function closeLoginTerminal(providerId: string): Promise<void> {
  const address = loginTerminals.get(providerId);
  if (!address) return;
  loginTerminals.delete(providerId);
  await herdr.killTerminal(address);
  await herdr.removeTerminal(address);
}

app.post<{ Params: { id: string } }>('/api/providers/:id/login', async (req, reply) => {
  const provider = providerRegistry.getProvider(req.params.id);
  if (!provider) return reply.code(404).send({ error: 'Provider not found' });
  // The command comes from the dependency manifest only, never from the request or provider config.
  const loginCmd = depsManager.loadManifest().dependencies.find((d) => d.id === provider.depId)?.loginCmd;
  if (!loginCmd) return reply.code(400).send({ error: `${provider.name} has no sign-in command.` });
  await closeLoginTerminal(provider.id);
  try {
    const herdrId = await herdr.runCommandTerminal(loginCmd);
    loginTerminals.set(provider.id, herdrId);
    return { herdrId, command: loginCmd };
  } catch (err) {
    return reply.code(500).send({ error: redactSecrets((err as Error).message) });
  }
});

app.delete<{ Params: { id: string } }>('/api/providers/:id/login', async (req) => {
  await closeLoginTerminal(req.params.id);
  return { ok: true };
});

app.delete<{ Params: { id: string } }>('/api/providers/:id', async (req, reply) => {
  const res = providerRegistry.deleteProvider(req.params.id);
  if (!res.ok) return reply.code(res.code).send({ error: res.error });
  providerSecrets.deleteKey(req.params.id);
  return { ok: true, providers: providerRegistry.getState().providers };
});

app.post<{ Params: { id: string } }>('/api/providers/:id/models/fetch', async (req, reply) => {
  const res = await providerRegistry.fetchModels(req.params.id);
  if (!res) return reply.code(404).send({ error: 'Provider not found' });
  return { ...res, providers: providerRegistry.getState().providers };
});

app.post<{ Body: { ids?: string[] } }>('/api/providers/models/fetch', async (req) => {
  const state = providerRegistry.getState();
  const targetIds =
    Array.isArray(req.body?.ids) && req.body.ids.length > 0
      ? req.body.ids.map(String)
      : state.providers.filter((p) => p.enabled).map((p) => p.id);

  const results: Record<string, { ok: boolean; count: number; source: 'live' | 'preset'; error?: string }> = {};
  await Promise.all(
    targetIds.map(async (id) => {
      const r = await providerRegistry.fetchModels(id);
      if (r) {
        results[id] = {
          ok: !r.error,
          count: r.models.length,
          source: r.source,
          error: r.error,
        };
      }
    })
  );
  return { results, providers: providerRegistry.getState().providers };
});

app.post<{
  Body: {
    skipped?: boolean;
    defaultOrchestrator?: RouteTarget;
    defaultOrchestratorFallback?: RouteTarget;
    worktreeByDefault?: boolean;
  };
}>('/api/providers/onboarding/complete', async (req) => {
  const done = providerRegistry.completeOnboarding();
  if (typeof req.body?.worktreeByDefault === 'boolean') {
    worktreeByDefault = req.body.worktreeByDefault;
  }
  let routingCfg = router.getConfig();
  if (!req.body?.skipped && (req.body?.defaultOrchestrator || req.body?.defaultOrchestratorFallback)) {
    routingCfg = router.updateConfig(providerRegistry.normalizeRoutingModels({
      ...routingCfg,
      defaultOrchestrator: req.body.defaultOrchestrator || routingCfg.defaultOrchestrator,
      defaultOrchestratorFallback:
        req.body.defaultOrchestratorFallback !== undefined
          ? req.body.defaultOrchestratorFallback
          : routingCfg.defaultOrchestratorFallback,
    }));
  }
  return {
    ok: true,
    onboardingCompleted: done.onboardingCompleted,
    onboardingCompletedAt: done.onboardingCompletedAt,
    routing: routingCfg,
    worktreeByDefault,
  };
});

app.get('/api/routing/models', async () => {
  return { models: providerRegistry.getRoutingModels() };
});

function filterLimitsByEnabledProviders<T extends { provider: string }>(limits: T[]): T[] {
  const enabled = new Set(
    providerRegistry
      .getState()
      .providers.filter((p) => p.enabled)
      .map((p) => p.id)
  );
  if (enabled.size === 0) return limits;
  return limits.filter((snap) => enabled.has(snap.provider));
}

let codexUsageSyncedAt = 0;
/** Codex agents run in their own terminals, so their tokens come from Codex's logs. */
function syncCodexUsage(days: number): void {
  const now = Date.now();
  if (now - codexUsageSyncedAt < 15_000) return;
  codexUsageSyncedAt = now;
  try {
    const sessions = db.listSessions();
    const agents = db.listAgentRunsByProvider('codex');
    const match = matchCodexRun(sessions, agents);
    const sql = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
    const rows = readCodexRuns(days > 0 ? now - (days + 1) * 86_400_000 : 0).map((run) => {
      const { session, project, agent } = match(run);
      return {
        key: `codex:${run.id}`,
        agentId: agent?.id ?? null,
        sessionId: session?.id ?? null,
        projectId: session?.project_id ?? project?.id ?? null,
        // A Codex Lead lives for the whole session, so it is found by the session, not by when it started.
        role: agent?.role ?? (session
          ? (agents.some((a) => a.session_id === session.id && a.role === 'orchestrator')
            ? 'orchestrator' : 'session-unlinked')
          : 'external-cli'),
        provider: 'codex' as ProviderId,
        model: run.model,
        domain: session?.project_domain ?? (session && projectForSession(session)?.domain)
          ?? project?.domain ?? ('EXTRAS' as const),
        inputTokens: run.inputTokens,
        outputTokens: run.outputTokens,
        durationMs: Math.max(0, run.endedAt - run.startedAt),
        createdAt: sql(run.endedAt),
      };
    });
    if (rows.length) db.upsertLoggedUsage(rows);
  } catch (err) {
    app.log.warn({ err }, 'Could not import Codex usage');
  }
}

app.get<{ Querystring: { days?: string; refresh?: string; scope?: string } }>('/api/usage', async (req) => {
  const hubOnly = req.query?.scope === 'hub';
  const rawDays = req.query?.days;
  const days = rawDays === 'all' ? 0 : Math.max(1, Math.min(365, Number(rawDays) || 30));
  const forceRefresh = req.query?.refresh === '1' || req.query?.refresh === 'true';
  syncCodexUsage(days);
  const [report, rawLimits] = await Promise.all([
    Promise.resolve(db.getUsageReport(days, { hubOnly })),
    usageLimits.getLimits(forceRefresh),
  ]);
  const limits = filterLimitsByEnabledProviders(rawLimits);
  const configuredProviders = providerRegistry.getState().providers;
  const byProvMap = new Map(report.byProvider.map((p) => [p.provider, p]));
  const providerIds: string[] = [];
  for (const p of configuredProviders) {
    const row = byProvMap.get(p.id as ProviderId);
    if (p.enabled || (row && row.requests > 0)) {
      providerIds.push(p.id);
    }
  }
  for (const row of report.byProvider) {
    if (row.requests > 0 && !providerIds.includes(row.provider)) {
      providerIds.push(row.provider);
    }
  }

  const roleLabels = new Map([
    ['orchestrator', 'lead-agent'],
    ['external-cli', 'External CLI (Codex)'],
    ['session-unlinked', 'Session (unlinked role)'],
    ['unattributed', 'External / Unlinked'],
  ]);
  const sessionLabel = (key: string) => {
    if (key.startsWith('external:')) {
      const pid = key.slice('external:'.length);
      return pid === 'other' ? 'External CLI · other dir' : `External CLI · ${projectsById.get(pid)?.name ?? pid}`;
    }
    if (key === 'none') return 'External CLI · other dir';
    const session = db.getSession(key);
    return session?.description?.replace(/\s+/g, ' ').trim() || session?.title || key;
  };

  return {
    days,
    scope: hubOnly ? 'hub' : 'all',
    limits,
    summary: {
      totalRequests: report.totals.requests,
      totalInputTokens: report.totals.inputTokens,
      totalOutputTokens: report.totals.outputTokens,
      totalTokens: report.totals.inputTokens + report.totals.outputTokens,
      totalDurationMs: report.totals.durationMs,
    },
    byProvider: providerIds.map((pid) => {
      const row = byProvMap.get(pid as ProviderId);
      return {
        provider: pid,
        requests: row?.requests || 0,
        inputTokens: row?.inputTokens || 0,
        outputTokens: row?.outputTokens || 0,
        durationMs: row?.durationMs || 0,
      };
    }),
    byDomain: report.byDomain,
    daily: report.daily,
    recent: report.recent,
    byModel: report.byModel,
    byProviderFamily: report.byProviderFamily,
    byRole: report.byRole.map(row => ({
      ...row,
      label: roleLabels.get(row.key) ?? row.label,
    })),
    bySession: report.bySession.map(row => ({
      ...row,
      label: sessionLabel(row.key),
      // The session's name, for the tooltip when the label is its description.
      detail: db.getSession(row.key)?.title,
    })),
  };
});

app.get<{ Querystring: { refresh?: string } }>('/api/usage/limits', async (req) => {
  const forceRefresh = req.query?.refresh === '1' || req.query?.refresh === 'true';
  const rawLimits = await usageLimits.getLimits(forceRefresh);
  return { limits: filterLimitsByEnabledProviders(rawLimits) };
});

app.post('/api/usage/reset', async () => {
  db.clearUsageEvents();
  return { ok: true };
});
app.put<{ Body: RoutingConfigFile; Querystring: { domain?: DomainName } }>('/api/routing', async (req) => {
  const routing = router.updateConfig(providerRegistry.normalizeRoutingModels(req.body));
  researchService.syncTopicModels();
  // Re-embed notes if the embedding model changed.
  vaultEmbeddings.backfill();
  return {
    routing,
    problems: providerRegistry.getRoutingProblems(routing, req.query.domain),
    info: providerRegistry.getRoutingInfo(routing, req.query.domain),
  };
});

const scopedVault = registerSessionMcps(app, vault, vaultSessionInfo, hubUrl, vaultRetrieval, db);
const mcpSecrets = new McpSecrets();
const mcpPool = new McpPool(mcpSecrets);
const mcpAccess = new McpAccess(db, mcpServers, id => agentsBlocked ? undefined : sessionScope(db.getSession(id)), (session, id) => mcpPool.stop(session, id));
const mcpProxy = new McpProxy(mcpAccess, mcpPool, event => app.log.info(event, 'MCP RPC'));
db.onMcpSessionInvalidated = session => mcpPool.stop(session);
registerMcpRoutes(app, CONFIG_DIR, mcpServers, db, mcpSecrets, id => mcpPool.stop(undefined, id));
const mcpLaunches = new McpLaunchManager(db, mcpAccess, scopedVault, mcpServers, hubUrl,
  path.join(ROOT_DIR, 'apps/hub/scripts/mcp-stdio.mjs'), reason => app.log.warn(reason));
herdr.mcpLauncher = mcpLaunches;
registerMcpGateway(app, mcpAccess, mcpProxy);
function notifyMcp(sessionId: string, worker: string | undefined, connection: string, declined = false) {
  const target = db.listSessionAgents(sessionId).nodes.find(run => worker
    ? run.herdr_id === worker : run.role === 'orchestrator' && !run.parent_agent_id);
  if (!target) return;
  // Persist only identifiers. Rebuild the notice against current access at delivery.
  db.db.prepare(`INSERT OR REPLACE INTO mcp_notices(launch_id,connection_id,declined)
    SELECT id,?,? FROM mcp_launches WHERE run_id=?`).run(connection, Number(declined), target.id);
}

let deliveringNotices = false;
async function deliverMcpNotices() {
  if (deliveringNotices || agentsBlocked) return;
  deliveringNotices = true;
  try {
    const pending = db.db.prepare(`SELECT n.*,l.run_id,l.session_id,a.herdr_id FROM mcp_notices n
      JOIN mcp_launches l ON l.id=n.launch_id JOIN agent_runs a ON a.id=l.run_id
      JOIN agent_tokens t ON t.run_id=a.id JOIN sessions s ON s.id=l.session_id
      WHERE s.status='active' ORDER BY n.id`).all();
    const visited = new Set<string>();
    for (const row of pending) {
      const address = String(row.herdr_id);
      if (visited.has(address)) continue;
      visited.add(address);
      const term = await herdr.getTerminal(address);
      if (!term || term.state !== 'live' || term.labels?.session !== row.session_id ||
          ['working', 'blocked'].includes(mapHcTerminalStatus(term))) continue;
      if (agentsBlocked || db.unverifiedMcpRuns.has(String(row.run_id)) ||
          !db.db.prepare('SELECT 1 FROM mcp_notices WHERE id=?').get(row.id)) continue;
      const session = String(row.session_id);
      const target = db.listSessionAgents(session).nodes.find(run => run.id === row.run_id && run.herdr_id === address);
      const connection = String(row.connection_id);
      let selected: boolean;
      try { selected = mcpAccess.session(session).selected.includes(connection); }
      catch { continue; }
      const allowed = target && ((target.role === 'orchestrator' && !target.parent_agent_id) ||
        mcpAccess.grants(session, address).includes(connection));
      const notice = target && allowed && selected !== Boolean(row.declined)
        ? mcpLaunches.notice(target, connection, Boolean(row.declined)) : '';
      if (notice) {
        try {
          const sess = db.getSession(session);
          if (!sess) continue;
          await checkRemoteInput(sess, address);
          const sent = await herdr.sendMessage(address, notice);
          if (sent.simulated) continue;
        } catch {
          app.log.warn({ session, address }, 'MCP notice deferred until the terminal accepts messages');
          continue;
        }
      }
      db.db.prepare('DELETE FROM mcp_notices WHERE id=?').run(row.id);
    }
  } catch {
    app.log.warn('MCP notice delivery deferred');
  } finally { deliveringNotices = false; }
}
registerSessionMcpRoutes(app, mcpAccess, mcpProxy, sessionId => emitEvent('session:mcps', { sessionId }),
  id => db.listSessionAgents(id).nodes.map(run => ({ herdrId: run.herdr_id, ...mcpLaunches.status(run) })), notifyMcp);
// Detached process groups do not receive the hub's termination signals.
const stopMcpChildren = () => {
  captures.dispose();
  mcpPool.shutdown();
};
const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
const handlers = signals.map(signal => {
  const handler = () => {
    stopMcpChildren();
    process.kill(process.pid, signal); // restore the normal signal exit status
  };
  process.once(signal, handler);
  return { signal, handler };
});
process.once('exit', stopMcpChildren);
app.addHook('onClose', async () => {
  for (const { signal, handler } of handlers) process.off(signal, handler);
  process.off('exit', stopMcpChildren);
  stopMcpChildren();
});

function checkAutomationConnections(sessionId: string) {
  return (_slug: string, ids: string[]) => {
    const { selected, domain } = mcpAccess.session(sessionId);
    mcpAccess.validate(ids, domain, selected);
  };
}

registerPluginRoutes(app, path.join(ROOT_DIR, 'config'));
registerInstalledPlugins(app, {
  stateDir: expandHome(process.env.NIU_STATE_DIR || '~/.local/state/niu-heimar-ide'),
  onChange: id => emitEvent('plugins:changed', { id }),
});

app.get('/api/sessions', async () => ({ sessions: db.listSessions() }));

app.post<{
  Body: {
    title?: string;
    description?: string;
    projectId?: string;
    machineId?: string;
    directory?: string;
    expectedDomain?: DomainName;
    worktree?: boolean;
    provider?: ProviderId;
    model?: string;
    mcpConnections?: string[];
  };
}>('/api/sessions', async (req, reply) => {
  const body = req.body;
  if (!body || typeof body !== 'object') throw new DirectoryError('directory_invalid');
  const directoryMode = 'directory' in body || 'machineId' in body || 'expectedDomain' in body;
  if (directoryMode && !authorizeDirectory(req, reply)) return reply;
  if (Array.isArray(body.mcpConnections) && body.mcpConnections.length) {
    await requirePairedBrowser(req, reply);
    if (reply.sent) return reply;
  }
  const chosenLead = body.provider !== undefined
    ? { provider: body.provider, model: body.model?.trim() || 'default' }
    : undefined;
  let lead: RouteTarget;
  const id = `sess-${crypto.randomUUID().slice(0, 6)}`;
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  let branch: string | null = null;
  let sess: SessionRecord;
  if (directoryMode) {
    if ('projectId' in body || (body.worktree !== undefined && body.worktree !== false) ||
        typeof body.machineId !== 'string' || typeof body.directory !== 'string' || !isDomain(body.expectedDomain)) {
      throw new DirectoryError('directory_invalid');
    }
    const checked = await directories.checkDirectory(body.machineId, body.directory, body.expectedDomain);
    if (!authorizeDirectory(req, reply)) return reply;
    const remote = checked.machineType === 'ssh';
    lead = resolveLead(checked.domain, chosenLead, remote ? 'codex' : undefined);
    checkDirectoryProvider(remote, lead.provider);
    const mcpConnections = mcpAccess.validate(body.mcpConnections === undefined ? [] : body.mcpConnections, checked.domain);
    if (remote) createRemoteLaunchFolder(id);
    try {
      sess = db.createSession({
        id, description, mcpConnections, title: body.title || `Session · ${path.basename(checked.path)}`,
        workspaceMode: 'directory', machineId: checked.machineId, machineTarget: checked.machineTarget,
        projectDomain: checked.domain, worktreePath: checked.path,
      });
    } catch (err) {
      if (remote) removeRemoteLaunchFolder(id);
      throw err;
    }
  } else {
    const project = body.projectId && projectsById.get(body.projectId);
    if (!project) return reply.code(404).send({ error: 'Unknown projectId' });
    lead = resolveLead(project.domain, chosenLead);
    const selection = mcpAccess.validate(body.mcpConnections === undefined ? [] : body.mcpConnections, project.domain);
    const useWorktree = typeof body.worktree === 'boolean' ? body.worktree : worktreeByDefault;
    sess = await createProjectSession(db, workspace, project, {
      id, description, title: body.title || `Session · ${project.name}`, useWorktree,
    }, () => mcpAccess.validate(selection, project.domain));
    branch = sess.worktree_branch;
  }

  db.upsertAgentRun({
    id: `${sess.id}:t1`,
    sessionId: sess.id,
    herdrId: 't1',
    parentAgentId: null,
    name: 'Main Lead',
    role: 'orchestrator',
    provider: lead.provider,
    model: lead.model,
    status: 'idle',
    summary: description
      ? `${description} · Initialized in ${branch || 'default branch'}.`
      : `Initialized in ${branch || 'default branch'}.`,
  });

  emitEvent('session:created', sess);
  return reply.code(201).send(sess);
});

/** Routes that start a process or hand work to one in the session's folder. */
const NEEDS_SESSION_FOLDER = new Set(
  [
    'ensure-lead',
    'spawn',
    'delegate',
    'orchestrator',
    'agents/:herdrId/restart',
    'agents/:herdrId/send',
    'terminal/write',
  ].map((route) => `/api/sessions/:id/${route}`)
);
// Checked before the route runs, so a lead is not stopped for a replacement that cannot start.
const AGENT_ACTIONS = new Set([
  ...NEEDS_SESSION_FOLDER,
  '/api/sessions/:id/agents/:herdrId/prompt',
  '/api/sessions/:id/agents/:herdrId/keys',
]);
app.addHook('preHandler', async (req, reply) => {
  if (agentsBlocked && AGENT_ACTIONS.has(req.routeOptions.url ?? '')) {
    return reply.code(423).send({ error: 'Agents are blocked while the screen is locked. Unlock to resume.' });
  }
});
app.addHook('preHandler', async (req, reply) => {
  if (!NEEDS_SESSION_FOLDER.has(req.routeOptions.url ?? '')) return;
  const sess = db.getSession((req.params as { id: string }).id);
  if (!sess || sess.workspace_mode === 'directory' || projectForSession(sess)?.type !== 'local') return;
  const error = missingWorktreeError(sess.worktree_path, sess.worktree_branch);
  if (error) return reply.code(409).send({ error });
});

app.patch<{ Params: { id: string }; Body: { archived?: boolean } }>(
  '/api/sessions/:id/archive',
  async (req, reply) => withSessionTransition(req.params.id, async () => {
    const sess = db.getSession(req.params.id);
    if (!sess) return reply.code(404).send({ error: 'Session not found' });
    const archived = Boolean(req.body?.archived);
    if (archived === (sess.status === 'archived')) return { session: sess };
    const event = archived && usesVault(sess) ? wikiJobs.sessionEvent(sess, 'archive') : undefined;
    if (archived) {
      if (event) {
        // The terminal text and transcript ownership must be copied while the processes still exist.
        try {
          await stageSessionWiki(sess, event);
        } catch {
          app.log.warn({ sessionId: sess.id }, 'Could not record the archive wiki copy');
          const project = projectForSession(sess);
          try {
            wikiJobs.stageSession(sess, event, project ? {
              failed: true,
              snapshot: { domain: project.domain, projectId: project.id, event, evidence: [],
                partial: ['The session copy could not be saved'] },
            } : undefined);
          } catch {
            app.log.warn({ sessionId: sess.id }, 'Could not queue a partial wiki copy');
          }
        }
      }
      await captureSessionHandoff(sess);
      await cleanupSessionProcesses(sess.id);
    } else {
      await resetStoppedAgents(sess);
    }
    const updated = db.updateSessionStatus(sess.id, archived ? 'archived' : 'active', event?.capturedAt);
    if (!updated) return reply.code(404).send({ error: 'Session not found' });
    if (event) {
      wikiJobs.publishSession(event);
    }
    emitEvent('session:updated', updated);
    return { session: updated };
  })
);

app.patch<{ Params: { id: string }; Body: { description?: string } }>(
  '/api/sessions/:id/summary',
  async (req, reply) => {
    const sess = db.getSession(req.params.id);
    if (!sess) return reply.code(404).send({ error: 'Session not found' });
    const desc = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
    const updated = db.updateSessionDescription(sess.id, desc, desc.length > 0);
    if (!updated) return reply.code(404).send({ error: 'Session not found' });
    emitEvent('session:updated', updated);
    return { session: updated };
  }
);

app.delete<{
  Params: { id: string };
  Querystring: { removeWorktree?: string; skipWikiSummary?: string };
  Body?: { removeWorktree?: boolean; skipWikiSummary?: boolean };
}>('/api/sessions/:id', async (req, reply) => withSessionTransition(req.params.id, async () => {
  const sess = db.getSession(req.params.id);
  if (!sess) return reply.code(404).send({ error: 'Session not found' });
  const skipSummary = req.body?.skipWikiSummary === true || req.query.skipWikiSummary === 'true';
  const event = skipSummary || !usesVault(sess) ? undefined : wikiJobs.sessionEvent(sess, 'delete');
  if (event) {
    try {
      await stageSessionWiki(sess, event);
    } catch {
      return reply.code(409).send({ code: 'WIKI_SNAPSHOT_FAILED',
        error: 'The session summary could not be copied. Retry or choose Delete without a wiki summary.' });
    }
  }
  await cleanupSessionProcesses(sess.id);

  const removeWorktree =
    req.body?.removeWorktree === true || req.query?.removeWorktree === 'true';
  let worktreeRemoved = false;
  let worktreeError: string | undefined;
  if (removeWorktree && usesVault(sess) && sess.worktree_enabled && sess.worktree_path) {
    const project = projectForSession(sess);
    if (project && sess.project_domain && project.domain !== sess.project_domain) {
      worktreeError = 'The project domain changed since this worktree was created';
    } else if (project) {
      const res = await workspace.removeWorktree(project, sess.worktree_path, sess.worktree_branch);
      worktreeRemoved = res.ok;
      if (!res.ok) worktreeError = res.error;
    }
  }

  try {
    attachments.deleteSessionAttachments(sess.id);
  } catch (err) {
    app.log.warn({ err, sessionId: sess.id }, 'Could not clean up session attachments');
  }
  db.deleteSession(sess.id);
  if (isRemoteSession(sess)) {
    try { removeRemoteLaunchFolder(sess.id); }
    catch (err) { app.log.warn({ err, sessionId: sess.id }, 'Could not remove SSH launch folder'); }
  }
  if (event) wikiJobs.publishSession(event);
  if (usesVault(sess)) wikiJobs.discardInterruptedCopies(sess.id);
  emitEvent('session:deleted', { id: sess.id });
  return { ok: true, id: sess.id, worktreeRemoved, worktreeError };
}));

app.get('/api/hc/terminals', async () => {
  // Keep the CLI's compact response, but only for known non-PTY addresses.
  const [summary, snapshot] = await Promise.all([herdr.sharedTerminals(true), hcRpc.sharedTerminalList()]);
  const visible = new Set(snapshot.filter(t => !isPty(t)).map(t => t.address));
  return { terminals: summary.filter(t => visible.has(t.address)) };
});

app.route<{ Params: { id: string; herdrId: string } }>({
  method: ['POST', 'DELETE'],
  url: '/api/sessions/:id/agents/:herdrId/error-ack',
  async handler(req, reply) {
    const { id, herdrId } = req.params;
    if (!db.getSession(id)) return reply.code(404).send({ error: 'Session not found' });
    const agent = db.listSessionAgents(id).nodes.find(n => n.herdr_id === herdrId);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });
    const node = db.setErrorAck(agent.id, req.method === 'POST');
    if (!node) return reply.code(409).send({ error: 'Agent is no longer in error' });
    emitEvent('agent:updated', { sessionId: id, node });
    refreshAttention?.();
    return { node };
  },
});

app.get('/api/agents/attention', async () => {
  const allNodes = db.listAllActiveAgents();
  const hcTerminals = await herdr.sharedTerminals(true);
  const byAddr = new Map(hcTerminals.map((t) => [t.address, t]));
  const nodes = allNodes
    .map((n) => {
      const t = byAddr.get(n.herdr_id);
      return {
        ...n,
        hc_state: t?.state ?? 'missing',
        status: t ? mapHcTerminalStatus(t) : 'idle',
      };
    })
    .filter((n) => n.status === 'blocked');
  return { nodes };
});

function checkAgentFolder(sess: SessionRecord, terminal: HcTerminalInfo | null) {
  if (wrongLaunchFolder(sess, terminal)) {
    throw new DirectoryError('directory_changed', 'This agent started in the wrong hub folder. Choose Restart agent before sending messages.');
  }
}

async function checkRemoteInput(sess: SessionRecord, address: string) {
  if (!isRemoteSession(sess)) return;
  if (!projectForSession(sess)) throw new DirectoryError('machine_changed', 'Session project or machine unavailable');
  const terminal = await ownedTerminal(sess.id, address);
  if (!terminal || terminal.state !== 'live') throw new DirectoryError('directory_changed', 'Cannot verify live agent session');
  checkAgentFolder(sess, terminal);
}

async function sessionAgentGraph(sess: SessionRecord | undefined, id: string) {
  const data = db.listSessionAgents(id);
  // When hc does not answer, the agents' state is unknown, not missing.
  const hcTerminals = await herdr.sharedTerminals(true, true).catch(() => null);
  const byAddr = new Map(hcTerminals?.map(t => [t.address, t]));
  const nodes = await Promise.all(data.nodes.map(async n => {
    const t = byAddr.get(n.herdr_id);
    const restartRequired = !!sess && isRemoteSession(sess) && t?.state === 'live' &&
      wrongLaunchFolder(sess, await ownedTerminal(id, n.herdr_id));
    return {
      ...n,
      ...mcpLaunches.status(n),
      restartRequired,
      hc_state: hcTerminals ? hcStateOf(t) : 'unknown',
      status: t ? mapHcTerminalStatus(t) : n.status,
      ...(wasTerminated(t) ? { summary: TERMINATED_SUMMARY } : {}),
    };
  }));
  return { nodes, edges: data.edges };
}

app.get<{ Params: { id: string } }>('/api/sessions/:id/agents', async (req) => {
  return sessionAgentGraph(db.getSession(req.params.id), req.params.id);
});

app.post<{
  Params: { id: string };
  Body?: { bypassPermissions?: boolean; permissionMode?: PermissionMode };
}>('/api/sessions/:id/ensure-lead', async (req, reply) => {
  const sess = db.getSession(req.params.id);
  if (!sess) return reply.code(404).send({ error: 'Session not found' });
  const leadHerdrId = await ensureSessionLeadTerminal(sess.id, {
    bypassPermissions: Boolean(req.body?.bypassPermissions),
    permissionMode: req.body?.permissionMode,
  });
  return { leadHerdrId, ...(await sessionAgentGraph(sess, sess.id)) };
});

app.post<{
  Params: { id: string };
  Body: {
    role?: string;
    taskType?: string;
    complexity?: TaskComplexity;
    task: string;
    activePaths?: string[];
    provider?: ProviderId;
    model?: string;
    effort?: string;
    fromHerdrId?: string;
    bypassPermissions?: boolean;
    permissionMode?: PermissionMode;
    mcps?: string[];
  };
}>('/api/sessions/:id/spawn', async (req, reply) => {
  if (router.isHubOnlyRole(req.body?.role) || router.isHubOnlyRole(req.body?.taskType)) {
    return reply.code(403).send({ error: 'This role is reserved for the hub' });
  }
  const { task, activePaths } = req.body;
  if (activePaths !== undefined && (!Array.isArray(activePaths) || activePaths.some(p => typeof p !== 'string'))) {
    return reply.code(400).send({ error: 'activePaths must be an array of strings' });
  }
  const sess = db.getSession(req.params.id);
  if (!sess) return reply.code(404).send({ error: 'Session not found' });
  const project = projectForSession(sess);
  if (!project) return reply.code(sess.workspace_mode === 'directory' ? 409 : 404).send({ error: 'Session project or machine unavailable' });

  const grantIds = req.body.mcps;
  const grantToken = agentToken(req);
  if (grantIds !== undefined && (!Array.isArray(grantIds) || grantIds.length > 0)) {
    mcpAccess.checkGrant(grantToken, sess.id, grantIds);
  }

  const exhaustedProviders = await getExhaustedProviders();
  let resolved: ReturnType<AgentRouter['resolveRoute']>;
  try {
    resolved = router.resolveRoute({
      role: req.body.role,
      taskType: req.body.taskType,
      task: req.body.task,
      complexity: req.body.complexity,
      provider: req.body.provider,
      model: req.body.model,
      effort: req.body.effort,
      domain: sess.project_domain ?? project.domain,
      excludedProvider: excludedProvider(sess),
      exhaustedProviders,
    });
  } catch (err) {
    if (!(err instanceof RouteTargetError)) throw err;
    return reply.code(422).send(err.toResponse());
  }

  if (router.isHubOnlyRole(resolved.normalizedRole)) {
    return reply.code(403).send({ error: 'This role is reserved for the hub' });
  }
  const lead = getSessionLead(sess.id);
  // The worker would report to the lead's address, where a shell now runs what it is sent.
  if (!req.body.fromHerdrId && lead && (await ownedTerminal(sess.id, lead.herdr_id))?.reason === 'lost') {
    return reply.code(409).send({ error: LOST_AGENT_ERROR });
  }
  const parentHerdrId = req.body.fromHerdrId || lead?.herdr_id || (await ensureSessionLeadTerminal(sess.id)) || undefined;
  if (isRemoteSession(sess)) {
    if (!parentHerdrId) throw new DirectoryError('directory_changed', 'Restart the lead before spawning a worker.');
    await checkRemoteInput(sess, parentHerdrId);
  }
  const parentAgentId =
    (req.body.fromHerdrId ? `${sess.id}:${req.body.fromHerdrId}` : lead?.id) ||
    (parentHerdrId ? `${sess.id}:${parentHerdrId}` : null);

  // Workers get the vault rules directly, so it does not depend on the lead passing them on.
  let workerTask = task;
  if (task && !task.includes('<niu-vault>')) {
    const brief = buildSessionVaultBrief(sess.id);
    if (brief) workerTask += `\n\n${brief}`;
  }
  if (task && !task.includes('<niu-vault-memory>')) {
    const memory = await sessionMemoryBrief(sess.id, resolved.normalizedRole, activePaths ?? extractPathsFromTask(task));
    if (memory) workerTask += `\n\n${memory}`;
  }

  workerTask = workerInstructions(workerTask || '', await instructions.brief(sess.id, projectsById));

  // Codex and Antigravity workers follow a lead running in Auto; otherwise they stop at every prompt.
  // Codex stays sandboxed. Antigravity's Auto skips every check: its reviewed `--mode auto` needs a
  // sandbox that is not available everywhere, and silently falls back to prompting.
  const requestedMode = req.body.permissionMode || (req.body.bypassPermissions ? 'auto' : undefined);
  const leadTerm = lead ? await herdr.getTerminal(lead.herdr_id) : null;
  let leadIsAuto = false;
  if (lead && leadTerm?.labels?.session === sess.id) {
    leadIsAuto = isAutoModeArgv(leadTerm.argv);
    if (!leadIsAuto && lead.provider === 'claude') {
      const transcript = await transcriptResolver.resolve(lead.herdr_id);
      const mode = transcript ? readClaudePermissionMode(transcript.file) : undefined;
      leadIsAuto = mode === 'auto' || mode === 'bypassPermissions';
    }
  }
  const workerMode = (provider: ProviderId) =>
    requestedMode || ((provider === 'codex' || provider === 'gemini-neon') && leadIsAuto ? 'auto' : undefined);

  let spawned = await spawnUnlessStopped(sess.id, () => herdr.spawnInteractiveAgent({
    provider: resolved.provider,
    model: resolved.model,
    effort: resolved.effort,
    cwd: agentCwd(sess),
    sessionId: sess.id,
    sessionTitle: sess.title,
    role: resolved.normalizedRole,
    name: resolved.normalizedRole,
    parentHerdrId,
    task: workerTask,
    pendingMcps: grantIds,
    permissionMode: workerMode(resolved.provider),
    addDirs: sessionVaultDirs(sess.id),
  }));

  // Automatic runtime fallback if primary CLI failed to spawn.
  const fallback = resolved.fallback;
  if (spawned.simulated && spawned.output !== STOPPED_DURING_SPAWN && fallback &&
      (fallback.provider !== resolved.provider || fallback.effort !== resolved.effort)) {
    const retry = await spawnUnlessStopped(sess.id, () => herdr.spawnInteractiveAgent({
      ...fallback,
      cwd: agentCwd(sess),
      sessionId: sess.id,
      sessionTitle: sess.title,
      role: resolved.normalizedRole,
      name: resolved.normalizedRole,
      parentHerdrId,
      task: workerTask,
      pendingMcps: grantIds,
      permissionMode: workerMode(fallback.provider),
      addDirs: sessionVaultDirs(sess.id),
    }));
    if (retry.output === STOPPED_DURING_SPAWN) spawned = retry;
    if (!retry.simulated) {
      spawned = retry;
      const fallbackReason = `${resolved.provider} CLI unavailable`;
      resolved = {
        ...resolved,
        ...fallback,
        effort: fallback.effort,
        fallback: undefined,
        fromModel: resolved.fromModel ?? resolved.model,
        usedFallback: true,
        fallbackReason,
        warnings: [
          `${fallbackReason}. Using ${fallback.provider}/${fallback.model}.`,
          ...router.effortWarnings(fallback),
        ],
      };
    }
  }

  if (spawned.output === STOPPED_DURING_SPAWN) return reply.code(409).send({ error: spawned.output });

  const runId = `${sess.id}:${spawned.herdrId}`;
  const node = db.upsertAgentRun({
    id: runId,
    sessionId: sess.id,
    herdrId: spawned.herdrId,
    parentAgentId,
    name: resolved.normalizedRole,
    role: resolved.normalizedRole,
    provider: resolved.provider,
    model: resolved.model,
    effort: resolved.effort,
    status: spawned.simulated ? 'error' : 'working',
    summary: resolved.usedFallback
      ? `[Fallback: ${resolved.fallbackReason}] ${req.body.task || spawned.output}`
      : req.body.task || spawned.output,
  });
  spawned.mcp?.bind(node);
  if (!spawned.simulated && workerTask?.trim()) briefedAgents.add(node.id);
  const edge = parentAgentId
    ? db.addAgentEdge({
        id: `edge-${crypto.randomUUID().slice(0, 8)}`,
        sessionId: sess.id,
        fromAgentId: parentAgentId,
        toAgentId: runId,
        edgeType: 'spawn',
        label: resolved.usedFallback
          ? `route:${resolved.normalizedRole} (fallback)`
          : `route:${resolved.normalizedRole}`,
      })
    : undefined;

function watchSpawnedSubagentForStream(params: {
  sessionId: string;
  leadHerdrId: string;
  workerHerdrId: string;
  workerName: string;
  workerProvider: ProviderId;
  workerModel: string;
  task: string;
}) {
  const { sessionId, leadHerdrId, workerHerdrId, workerName, workerProvider, workerModel, task } = params;
  const streamRunId = `sub:${workerHerdrId}`;
  const startedAt = Date.now();
  const key = `${sessionId}:${workerHerdrId}`;
  // A reused terminal address: close the old stream before this one opens under the same id.
  subagentWatches.get(key)?.stop();
  const initialActivity = {
    id: `${streamRunId}:task`,
    kind: 'worker' as const,
    label: task.trim() ? task.trim().slice(0, 180) : `Spawned ${workerName}`,
    status: 'running' as const,
    startedAt,
    provider: workerProvider,
    herdrId: workerHerdrId,
  };

  emitEvent('agent:run:start', {
    sessionId,
    herdrId: leadHerdrId,
    runId: streamRunId,
    startedAt,
    workerName,
    workerHerdrId,
    workerProvider,
    workerModel,
    activities: [initialActivity],
  });

  let lastSummary = '';
  let sawWorking = false;
  let lastScreenText = '';
  let sawScreenActivity = false;
  let stableIdleChecks = 0;
  let actSeq = 0;
  let polls = 0;
  // Counted apart from polls: skipped ticks must not stop the every-other-check screen read.
  let checks = 0;
  const maxPolls = 400; // ~10 min at 1.5s interval

  const check = skipWhileBusy(async () => {
    checks += 1;
    try {
      const term = await herdr.getTerminal(workerHerdrId);
      if (subagentWatches.get(key) !== watch) return;
      if (!term) {
        endWatch();
        const existingNode = db.findAgentByHerdrId(workerHerdrId);
        if (existingNode && existingNode.status !== 'done' && existingNode.status !== 'error') {
          const updatedNode = db.upsertAgentRun({
            id: existingNode.id,
            sessionId: existingNode.session_id,
            herdrId: existingNode.herdr_id,
            parentAgentId: existingNode.parent_agent_id,
            name: existingNode.name,
            role: existingNode.role,
            provider: existingNode.provider,
            model: existingNode.model,
            status: 'done',
            summary: lastSummary || existingNode.summary,
          });
          emitEvent('agent:updated', { sessionId, node: updatedNode });
        }
        emitEvent('agent:run:done', {
          sessionId,
          herdrId: leadHerdrId,
          runId: streamRunId,
          status: 'done',
          durationMs: Date.now() - startedAt,
        });
        return;
      }
      const st = mapHcTerminalStatus(term);
      const hasStructuredStatus = Boolean(
        term.status && (typeof term.status === 'string' ? term.status : term.status.state)
      );
      const rawSummary = extractTerminalStatusSummary(term);
      if (st === 'working') sawWorking = true;
      if (rawSummary && rawSummary !== lastSummary) {
        lastSummary = rawSummary;
        actSeq += 1;
        emitEvent('agent:run:activity', {
          sessionId,
          herdrId: leadHerdrId,
          runId: streamRunId,
          activity: {
            id: `${streamRunId}:st-${actSeq}`,
            kind: 'status',
            label: rawSummary,
            status: st === 'done' ? 'done' : st === 'error' ? 'error' : 'running',
            startedAt: Date.now(),
            provider: workerProvider,
            herdrId: workerHerdrId,
          },
        });
      }

      // Fallback completion detection for interactive CLIs that herdr-core does not track natively (e.g. opencode)
      let untrackedFinished = false;
      if (!hasStructuredStatus && term.state === 'live' && checks % 2 === 0) {
        try {
          const screenRaw = await herdr.readTerminalText(workerHerdrId, 40);
          const normalized = screenRaw
            .split('\n')
            .map((l) => l.trimEnd())
            .filter((l) => l.trim().length > 0)
            .join('\n');
          const isBusyScreen =
            /\b(esc\s+interrupt|thinking|generating|working\.\.\.|running\s+command)\b|[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏⣾⣽⣻⢿⡿⣟⣯⣷]/i.test(
              normalized
            );
          if (isBusyScreen || (lastScreenText && normalized !== lastScreenText)) {
            sawScreenActivity = true;
            stableIdleChecks = 0;
          } else if (!isBusyScreen && normalized.length > 0 && normalized === lastScreenText) {
            stableIdleChecks += 1;
          }
          lastScreenText = normalized;
          untrackedFinished =
            (sawScreenActivity && stableIdleChecks >= 2 && Date.now() - startedAt > 6000) ||
            (stableIdleChecks >= 4 && Date.now() - startedAt > 12000);
        } catch {
          // ignore transient read errors
        }
      }

      const finished =
        term.state === 'finished' ||
        st === 'done' ||
        st === 'error' ||
        (sawWorking && st === 'idle' && Date.now() - startedAt > 4000) ||
        untrackedFinished ||
        // A long task is not finished: giving up on it marked working agents as done after 10 minutes.
        (polls >= maxPolls && st !== 'working' && st !== 'blocked');

      if (finished) {
        endWatch();
        const finalStatus: 'error' | 'done' = st === 'error' ? 'error' : 'done';
        const existingNode = db.findAgentByHerdrId(workerHerdrId);
        if (existingNode && existingNode.status !== finalStatus) {
          const updatedNode = db.upsertAgentRun({
            id: existingNode.id,
            sessionId: existingNode.session_id,
            herdrId: existingNode.herdr_id,
            parentAgentId: existingNode.parent_agent_id,
            name: existingNode.name,
            role: existingNode.role,
            provider: existingNode.provider,
            model: existingNode.model,
            status: finalStatus,
            summary: lastSummary || existingNode.summary,
          });
          emitEvent('agent:updated', { sessionId, node: updatedNode });
        }
        let tail = '';
        try {
          const raw = await herdr.readTerminalText(workerHerdrId, 50);
          const cleaned = raw
            .split('\n')
            .map((l) => l.trimEnd())
            .filter((l) => l.trim().length > 0 && !/^[─━═╭╰│\s]+$/.test(l))
            .slice(-18)
            .join('\n');
          const session = db.getSession(sessionId);
          const project = sessionScope(session);
          tail = compactImages(cleaned, project && saveImage(sessionId, project.domain));
        } catch {
          // ignore
        }
        // Codex tokens come exactly from its own logs; the others are estimated from the task and the final output.
        if (workerProvider !== 'codex' && existingNode) {
          const workerSession = db.getSession(sessionId);
          const workerProject = sessionScope(workerSession);
          db.recordUsageEvent({
            sessionId,
            herdrId: workerHerdrId,
            role: existingNode.role,
            provider: workerProvider,
            model: workerModel,
            domain: workerProject?.domain ?? 'PERSONAL',
            inputTokens: estimateTokens(task),
            outputTokens: estimateTokens(tail),
            costUsd: 0,
            durationMs: Date.now() - startedAt,
            source: 'estimated',
          });
        }
        emitEvent('hc:message', {
          sessionId,
          fromHerdrId: workerHerdrId,
          toHerdrId: leadHerdrId,
          agentHerdrId: workerHerdrId,
          label: `from ${workerHerdrId} · ${workerName}`,
          direction: 'to-lead',
        });
        emitEvent('agent:run:done', {
          sessionId,
          herdrId: leadHerdrId,
          runId: streamRunId,
          status: st === 'error' ? 'error' : 'done',
          durationMs: Date.now() - startedAt,
          output: lastSummary || tail || `Finished (${workerName})`,
        });
      }
    } catch {
      // best-effort polling
    }
  });

  const timer = setInterval(() => {
    if (Date.now() - startedAt > SUBAGENT_WATCH_MAX_MS) return watch.stop();
    polls += 1;
    void check();
  }, 1500);
  timer.unref?.();
  const endWatch = () => {
    clearInterval(timer);
    if (subagentWatches.get(key) === watch) subagentWatches.delete(key);
  };
  const watch: { timer: typeof timer; stop: () => void } = {
    timer,
    stop: () => {
      endWatch();
      emitEvent('agent:run:done', {
        sessionId, herdrId: leadHerdrId, runId: streamRunId, status: 'done', durationMs: Date.now() - startedAt,
      });
    },
  };
  subagentWatches.set(key, watch);
}

  if (!spawned.simulated && grantIds?.length) {
    try {
      // The lead token or selection may have changed during launch.
      const grants = mcpAccess.grant(grantToken, sess.id, spawned.herdrId, grantIds);
      for (const id of grants) notifyMcp(sess.id, spawned.herdrId, id);
    } catch {
      resolved.warnings.push('Worker started without MCP grants. Check the current selection and issue grants again.');
      app.log.warn({ sessionId: sess.id, runId }, 'Could not grant MCP access after spawn');
    }
  }
  emitEvent('agent:spawned', { sessionId: sess.id, node, edge });
  if (!spawned.simulated && parentHerdrId) {
    emitEvent('hc:message', {
      sessionId: sess.id,
      fromHerdrId: parentHerdrId,
      toHerdrId: spawned.herdrId,
      agentHerdrId: spawned.herdrId,
      label: `to ${spawned.herdrId} · ${node.name}`,
      direction: 'to-agent',
    });
    watchSpawnedSubagentForStream({
      sessionId: sess.id,
      leadHerdrId: parentHerdrId,
      workerHerdrId: spawned.herdrId,
      workerName: node.name,
      workerProvider: resolved.provider,
      workerModel: resolved.model,
      task: req.body.task || '',
    });
  }
  return { node, edge, resolved, simulated: spawned.simulated };
});

// Inter-agent delegation alias with identical route enforcement & fallback semantics.
app.post<{
  Params: { id: string };
  Body: {
    role?: string;
    taskType?: string;
    complexity?: TaskComplexity;
    task: string;
    activePaths?: string[];
    provider?: ProviderId;
    model?: string;
    effort?: string;
    fromHerdrId?: string;
    bypassPermissions?: boolean;
    permissionMode?: PermissionMode;
    mcps?: string[];
  };
}>('/api/sessions/:id/delegate', async (req, reply) => {
  const res = await app.inject({
    method: 'POST',
    url: `/api/sessions/${encodeURIComponent(req.params.id)}/spawn`,
    headers: { 'x-niu-agent-token': agentToken(req) },
    payload: req.body,
  });
  return reply.code(res.statusCode).send(res.json());
});

app.patch<{
  Params: { id: string };
  Body: {
    provider: ProviderId;
    model: string;
    bypassPermissions?: boolean;
    permissionMode?: PermissionMode;
    forceRestart?: boolean;
  };
}>(
  '/api/sessions/:id/orchestrator',
  async (req, reply) => withSessionTransition(req.params.id, async () => {
    const sess = db.getSession(req.params.id);
    if (!sess) return reply.code(404).send({ error: 'Session not found' });
    if (sess.status !== 'active') return reply.code(409).send({ error: 'The session is archived' });
    const project = projectForSession(sess);
    if (!project) return reply.code(sess.workspace_mode === 'directory' ? 409 : 404).send({ error: 'Session project or machine unavailable' });
    const cwd = workFolder(sess);

    const targetProvider = req.body.provider;
    requireLeadProvider(targetProvider, sessionScope(sess)?.domain ?? 'WORK');
    await readyDirectory(sess, targetProvider);
    const targetModel = (req.body.model || 'default').trim() || 'default';
    const requestedRestart = Boolean(req.body.forceRestart);

    const { nodes: allNodes } = db.listSessionAgents(sess.id, { includeParked: true });
    const liveTerms = await liveSessionLeads(sess, allNodes);
    const liveByAddr = new Map(
      liveTerms.filter((t) => t.state === 'live').map((t) => [t.address, t])
    );

    const oldLead =
      allNodes.find((n) => n.role === 'orchestrator') ||
      allNodes.find((n) => n.role !== 'orchestrator-parked' && !n.parent_agent_id);

    const forceRestart = requestedRestart || (!!oldLead && wrongLaunchFolder(sess, liveByAddr.get(oldLead.herdr_id)));

    // Already on this live lead — nothing to switch (unless forceRestart requested, e.g. Auto-Approve toggle).
    if (
      !forceRestart &&
      oldLead &&
      oldLead.provider === targetProvider &&
      oldLead.model === targetModel &&
      liveByAddr.has(oldLead.herdr_id)
    ) {
      return { node: oldLead, reused: true, handoffSent: false };
    }

    const workers = allNodes.filter(
      (n) => n.role !== 'orchestrator' && n.role !== 'orchestrator-parked'
    );

    // Find a live parked lead for the requested provider/model (and prune any dead parked rows for it).
    let parkedMatch: AgentRunRecord | undefined;
    if (!forceRestart) {
      for (const candidate of allNodes) {
        if (
          candidate.role === 'orchestrator-parked' &&
          candidate.provider === targetProvider &&
          candidate.model === targetModel
        ) {
          if (!parkedMatch && liveByAddr.has(candidate.herdr_id) && !wrongLaunchFolder(sess, liveByAddr.get(candidate.herdr_id))) {
            parkedMatch = candidate;
          } else if (!liveByAddr.has(candidate.herdr_id)) {
            if (await ownedTerminal(sess.id, candidate.herdr_id)) await herdr.removeTerminal(candidate.herdr_id);
            db.deleteAgentRun(candidate.id);
          }
        }
      }
    }

    // Finish handoff and MCP preparation before changing the current lead.
    const handoffTask = parkedMatch ? undefined : await buildLeadHandoffPrompt({
      sessionTitle: sess.title, oldLead: oldLead && (!isRemoteSession(sess) || liveByAddr.has(oldLead.herdr_id)) ? oldLead : undefined,
      project, cwd, workers, directory: sess.workspace_mode === 'directory',
    });
    const preparedMcp = parkedMatch ? undefined : buildMcpLaunch({
      sessionId: sess.id, provider: targetProvider, role: 'orchestrator',
    }, mcpLaunches);
    const task = handoffTask ? `${(await buildLeadDelegationBrief(sess.id, preparedMcp?.header)).interactive}\n\n${handoffTask}` : handoffTask;

    const retireLead = async () => {
      // Park the previous lead if it is still live (or kill it when force-restarting for new CLI flags).
      if (oldLead) {
        if (!forceRestart && liveByAddr.has(oldLead.herdr_id)) {
          db.updateAgentRole(
            oldLead.id,
            'orchestrator-parked',
            `Parked ${oldLead.provider}/${oldLead.model} (${oldLead.herdr_id})`
          );
        } else {
          await retireTerminal(sess.id, oldLead.herdr_id);
          db.deleteAgentRun(oldLead.id);
        }
      }
    };
    const replaceFirst = !usesVault(sess) || isRemoteSession(sess);
    if (parkedMatch && usesVault(sess)) await readyProject(sess, targetProvider);
    if (parkedMatch) await retireLead();

    // Option 1: Re-attach to an existing live parked lead for this provider/model.
    if (parkedMatch) {
      const liveTerm = liveByAddr.get(parkedMatch.herdr_id);
      const node = db.upsertAgentRun({
        id: parkedMatch.id,
        sessionId: sess.id,
        herdrId: parkedMatch.herdr_id,
        parentAgentId: null,
        name: 'Main Lead',
        role: 'orchestrator',
        provider: parkedMatch.provider,
        model: parkedMatch.model,
        status: liveTerm ? mapHcTerminalStatus(liveTerm) : 'idle',
        summary: `Re-attached to live ${parkedMatch.provider}/${parkedMatch.model} (${parkedMatch.herdr_id}).`,
      });
      mcpLaunches.rotate(node);
      briefedAgents.delete(node.id);
      emitEvent('session:agents:refresh', { sessionId: sess.id, lead: node });
      const updatedSess = db.getSession(sess.id);
      if (updatedSess) emitEvent('session:updated', updatedSess);
      return { node, reused: true, handoffSent: false };
    }

    const spawned = await replaceAgent(replaceFirst, retireLead, () => spawnUnlessStopped(sess.id, () => herdr.spawnInteractiveAgent({
      provider: targetProvider,
      model: targetModel,
      cwd: agentCwd(sess),
      sessionId: sess.id,
      sessionTitle: sess.title,
      role: 'orchestrator',
      name: 'Main Lead',
      task,
      preparedMcp,
      bypassPermissions: Boolean(req.body.bypassPermissions),
      permissionMode: req.body.permissionMode,
      addDirs: sessionVaultDirs(sess.id),
    })));
    if (replaceFirst && spawned.simulated) return reply.code(502).send({ error: spawned.output });
    if (handoffTask && !spawned.simulated) {
      briefedAgents.add(`${sess.id}:${spawned.herdrId}`);
      sentRouting.set(`${sess.id}:${spawned.herdrId}`, delegationPolicy(sess.id));
    }

    const node = db.upsertAgentRun({
      id: `${sess.id}:${spawned.herdrId}`,
      sessionId: sess.id,
      herdrId: spawned.herdrId,
      parentAgentId: null,
      name: 'Main Lead',
      role: 'orchestrator',
      provider: targetProvider,
      model: targetModel,
      status: spawned.simulated ? 'error' : 'idle',
      summary: handoffTask
        ? `Switched Main Lead to ${targetProvider}/${targetModel} (${spawned.herdrId}) with context handoff.`
        : `Switched Main Lead to ${targetProvider}/${targetModel} (${spawned.herdrId}).`,
    });
    spawned.mcp?.bind(node);
    emitEvent('session:agents:refresh', { sessionId: sess.id, lead: node });
    const updatedSess = db.getSession(sess.id);
    if (updatedSess) emitEvent('session:updated', updatedSess);
    return { node, reused: false, handoffSent: Boolean(handoffTask) };
  })
);

app.post<{
  Params: { id: string; herdrId: string };
  Body: { bypassPermissions?: boolean; permissionMode?: PermissionMode };
}>(
  '/api/sessions/:id/agents/:herdrId/restart',
  async (req, reply) => withSessionTransition(req.params.id, async () => {
    const sess = db.getSession(req.params.id);
    if (!sess) return reply.code(404).send({ error: 'Session not found' });
    if (sess.status !== 'active') return reply.code(409).send({ error: 'The session is archived' });
    const project = projectForSession(sess);
    if (!project) return reply.code(sess.workspace_mode === 'directory' ? 409 : 404).send({ error: 'Session project or machine unavailable' });
    const { nodes } = db.listSessionAgents(sess.id);
    const agent = nodes.find((n) => n.herdr_id === req.params.herdrId);
    if (!agent) return reply.code(404).send({ error: 'Agent not found' });

    if (agent.role === 'orchestrator' || agent.role === 'orchestrator-parked' || !agent.parent_agent_id) {
      requireLeadProvider(agent.provider, sessionScope(sess)?.domain ?? 'WORK');
    }
    await readyDirectory(sess, agent.provider);
    const parentNode = agent.parent_agent_id ? nodes.find(n => n.id === agent.parent_agent_id) : undefined;
    if (parentNode) await checkRemoteInput(sess, parentNode.herdr_id);
    const preparedMcp = buildMcpLaunch({ sessionId: sess.id, provider: agent.provider, role: agent.role }, mcpLaunches);
    const restoreGrants = mcpAccess.captureRestartGrants(sess.id, agent.herdr_id);
    const retireAgent = async () => {
      await retireTerminal(sess.id, agent.herdr_id);
      db.deleteAgentRun(agent.id);
    };
    const replaceFirst = !usesVault(sess) || isRemoteSession(sess);

    const spawned = await replaceAgent(replaceFirst, retireAgent, () => spawnUnlessStopped(sess.id, () => herdr.spawnInteractiveAgent({
      preparedMcp,
      provider: agent.provider,
      model: agent.model,
      effort: agent.effort ?? undefined,
      cwd: agentCwd(sess),
      sessionId: sess.id,
      sessionTitle: sess.title,
      role: agent.role,
      name: agent.name,
      parentHerdrId: parentNode?.herdr_id,
      bypassPermissions: Boolean(req.body?.bypassPermissions),
      permissionMode: req.body?.permissionMode,
      addDirs: sessionVaultDirs(sess.id),
    })));
    if (replaceFirst && spawned.simulated) return reply.code(502).send({ error: spawned.output });
    const node = db.upsertAgentRun({
      id: `${sess.id}:${spawned.herdrId}`,
      sessionId: sess.id,
      herdrId: spawned.herdrId,
      parentAgentId: agent.parent_agent_id,
      name: agent.name,
      role: agent.role,
      provider: agent.provider,
      model: agent.model,
      effort: agent.effort,
      status: spawned.simulated ? 'error' : 'idle',
      summary: spawned.output,
    });
    spawned.mcp?.bind(node);
    briefedAgents.delete(node.id);
    let warning: string | undefined;
    if (!spawned.simulated) {
      try {
        restoreGrants(node.herdr_id);
        for (const id of mcpAccess.grants(sess.id, node.herdr_id)) notifyMcp(sess.id, node.herdr_id, id);
      }
      catch {
        warning = 'Agent restarted without MCP grants. Check the selection and issue grants again.';
        app.log.warn({ sessionId: sess.id, runId: node.id }, 'Could not restore MCP grants');
      }
    }
    emitEvent('session:agents:refresh', { sessionId: sess.id, node });
    return { node, warning };
  })
);

app.delete<{ Params: { id: string; herdrId: string } }>(
  '/api/sessions/:id/agents/:herdrId',
  async (req, reply) => {
    const sess = db.getSession(req.params.id);
    if (!sess) return reply.code(404).send({ error: 'Session not found' });
    const { nodes } = db.listSessionAgents(sess.id);
    const agent = nodes.find((n) => n.herdr_id === req.params.herdrId);
    stopSubagentWatches(sess.id, req.params.herdrId);
    await herdr.killTerminal(req.params.herdrId);
    await herdr.removeTerminal(req.params.herdrId);
    if (agent) db.deleteAgentRun(agent.id);
    emitEvent('session:agents:refresh', { sessionId: sess.id });
    return { ok: true };
  }
);

registerAttachmentDelete(app, attachments, id => {
  const sess = db.getSession(id);
  const scope = sessionScope(sess);
  return scope && imageScope(scope.id, scope.domain);
});

registerTraceImages(app, traceImages, attachments.rootDir, id => {
  const sess = db.getSession(id);
  const project = sess && projectForSession(sess);
  const scope = sessionScope(sess);
  if (!sess || !scope) return;
  return {
    scope: imageScope(sess.id, scope.domain),
    vaultDirs: sessionVaultDirs(sess.id),
    root: project?.type === 'local' ? expandHome(sess.worktree_path || project.path) : undefined,
  };
});

app.post<{
  Body: {
    sessionId?: string;
    files?: Array<{ name: string; mimeType?: string; dataBase64: string }>;
    name?: string;
    mimeType?: string;
    dataBase64?: string;
  };
}>('/api/attachments', async (req, reply) => {
  try {
    const list = Array.isArray(req.body?.files)
      ? req.body.files
      : req.body?.name && req.body?.dataBase64
        ? [{ name: req.body.name, mimeType: req.body.mimeType, dataBase64: req.body.dataBase64 }]
        : [];
    if (list.length === 0) {
      return reply.code(400).send({ error: 'No files provided' });
    }
    const sess = req.body.sessionId && db.getSession(req.body.sessionId);
    const owner = sess && sessionScope(sess);
    if (req.body.sessionId && !owner) return reply.code(404).send({ error: 'Attachment session or project not found' });
    const scope = owner ? imageScope(owner.id, owner.domain) : undefined;
    const saved = list.map((f) => attachments.saveBase64File(f, scope));
    return reply.code(201).send({ attachments: saved });
  } catch (err) {
    return reply.code(400).send({ error: (err as Error).message });
  }
});

// Stage already-uploaded attachments beside a PTY (hc put) so a terminal CLI such as Claude Code can read them.
app.post<{ Params: { herdrId: string }; Body: { attachments?: Array<{ id: string; name: string }> } }>(
  '/api/hc/:herdrId/stage',
  async (req, reply) => {
    if (!/^[\w.-]{1,64}$/.test(req.params.herdrId)) {
      return reply.code(400).send({ error: 'Invalid terminal id' });
    }
    const list = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
    if (list.length === 0) return reply.code(400).send({ error: 'No attachments provided' });

    // An upload that belongs to a session may only be staged beside that session's terminals.
    const terminal = await herdr.getTerminal(req.params.herdrId, { timeout: 5000, inspectPrompt: false });
    const session = db.getSession(terminal?.labels?.session ?? db.findAgentByHerdrId(req.params.herdrId)?.session_id ?? '');
    const owner = sessionScope(session);
    // Never matches an owner record, so a terminal outside a session takes unowned uploads only.
    const scope = owner ? imageScope(owner.id, owner.domain) : 'no-session';

    const paths: string[] = [];
    for (const att of list) {
      if (!att || typeof att.id !== 'string' || typeof att.name !== 'string') {
        return reply.code(400).send({ error: 'Malformed attachment' });
      }
      const resolved = attachments.resolveFile(att.id, att.name, scope);
      if (!resolved) return reply.code(404).send({ error: `Attachment not found: ${att.name}` });
      const staged = await herdr.putFile(req.params.herdrId, resolved.filePath);
      if (!staged.ok || !staged.path) {
        return reply.code(502).send({ error: staged.error || `hc put failed for ${att.name}` });
      }
      paths.push(staged.path);
    }
    return { paths };
  }
);

app.get<{ Params: { id: string; name: string } }>('/api/attachments/:id/:name', async (req, reply) => {
  const resolved = attachments.resolveFile(req.params.id, req.params.name);
  if (!resolved) return reply.code(404).send({ error: 'Attachment not found' });
  // Opened before any header is sent, so that a failure is still an error response.
  const file = await fs.promises.open(resolved.filePath, 'r').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  if (!file) return reply.code(404).send({ error: 'Attachment not found' });
  const { size } = await file.stat().catch(async (err: unknown) => {
    await file.close();
    throw err;
  });
  return reply
    .code(200)
    .header('Cache-Control', 'private, max-age=3600')
    .header('X-Content-Type-Options', 'nosniff')
    .header('Content-Security-Policy', 'sandbox')
    .header('Content-Length', size)
    .type(resolved.mimeType)
    .send(file.createReadStream());
});

app.post<{
  Params: { id: string; herdrId: string };
  Body: { message?: string; approveOnce?: boolean; attachments?: ChatAttachment[]; runId?: string; btw?: boolean; skillSlug?: string };
}>(
  '/api/sessions/:id/agents/:herdrId/send',
  async (req, reply) => {
    const sess = db.getSession(req.params.id);
    if (!sess) return reply.code(404).send({ error: 'Session not found' });
    const project = projectForSession(sess);
    const { nodes } = db.listSessionAgents(sess.id);
    if (!project) return reply.code(sess.workspace_mode === 'directory' ? 409 : 404).send({ error: 'Session project or machine unavailable' });
    const target = req.params.herdrId;
    const terminal = nodes.some(n => n.herdr_id === target) ? await herdr.getTerminal(target) : null;
    const agent = sessionSendTarget(nodes, sess.id, project.domain, target, terminal);
    if (!agent) return reply.code(404).send({ error: 'Agent not found in this session' });
    if (terminal?.reason === 'lost') return reply.code(409).send({ error: LOST_AGENT_ERROR });
    checkAgentFolder(sess, terminal);
    if (terminal && mapHcTerminalStatus(terminal) === 'blocked') {
      return reply.code(409).send({ error: 'Cannot send. The agent is waiting for your answer in the terminal.' });
    }
    const missing: string[] = [];
    const message = withPickedSkill(req.body.message || '', req.body.skillSlug, project.domain,
      req.body.skillSlug === undefined ? [] : db.listSkills(), mcpServers, (_slug, ids) => {
        const { selected, domain } = mcpAccess.session(sess.id);
        missing.push(...mcpAccess.validate(ids, domain).filter(id => !selected.includes(id)));
      }, false, usesVault(sess));
    if (message === null) return reply.code(404).send({ error: 'Skill unavailable in this domain' });
    if (missing.length) {
      const token = agentToken(req);
      // A paired API client can open a request. Decisions still require niu_pair.
      if (!hasPairedClient(req)) {
        if (token && !req.headers.origin && !req.headers['sec-fetch-site'])
          mcpAccess.authenticate(token, sess.id, true);
        else {
          await requirePairedBrowser(req, reply);
          if (reply.sent) return reply;
        }
      }
      const slug = req.body.skillSlug!;
      const requestIds = missing.map(id => {
        const request = mcpAccess.request(sess.id, id, 'skill', slug, 'Required by ' + slug);
        if (!request) throw new Error('Could not create MCP request');
        return String(request.id);
      });
      emitEvent('session:mcps', { sessionId: sess.id });
      return reply.code(409).send({ code: 'mcp_confirmation_required', missing, requestIds,
        error: 'MCP confirmation required before applying this skill: ' + missing.join(', ') });
    }
    const prepared = await attachments.prepareForSend(
      req.body.attachments ?? [],
      imageScope(sess.id, project.domain),
      project.type === 'ssh',
      file => herdr.putFile(req.params.herdrId, file),
    );
    if (!prepared.attached) return reply.code(prepared.status).send({ error: prepared.error });
    const attached = prepared.attached;
    let headlessMessage: string | undefined;
    let promptText = formatPromptWithAttachments(message, attached);
    const slashCommand = promptText.trimStart().startsWith('/');
    const ptyRecipe = !slashCommand && !req.body.btw && !briefedAgents.has(agent.id) ? mcpLaunches.usage(agent) : '';
    // Brief the Main Lead on delegation once per lead process, so routing actually gets used.
    if (!slashCommand && agent?.role === 'orchestrator' && !req.body.btw) {
      const briefKey = `${sess.id}:${agent.herdr_id}`;
      if (!briefedAgents.has(briefKey)) {
        const brief = await buildLeadDelegationBrief(sess.id, mcpLaunches.leadHeader(agent));
        headlessMessage = `${brief.headless}\n\n${promptText}`;
        promptText = `${brief.interactive}\n\n${promptText}`;
      } else if (sentRouting.has(briefKey) && sentRouting.get(briefKey) !== delegationPolicy(sess.id)) {
        const update = [
          DELEGATION_BRIEF_OPEN,
          'Agent routing has changed. The policy below replaces the routing policy you were given earlier; your other instructions still apply.',
          '',
          delegationPolicy(sess.id),
          DELEGATION_BRIEF_CLOSE,
        ].join('\n');
        headlessMessage = `${update}\n\n${promptText}`;
        promptText = headlessMessage;
      }
    }
    const routing = agent.role === 'orchestrator' ? delegationPolicy(sess.id) : undefined;
    const named = agent.role === 'orchestrator' && !slashCommand
      ? router.mentionedRoutes(req.body.message || '', sessionScope(sess)?.domain, excludedProvider(sess))
      : '';
    if (named) {
      // Wrapped like the brief, so the transcript shows only what the user typed.
      const block = `\n\n${DELEGATION_BRIEF_OPEN}\n${named}\n${DELEGATION_BRIEF_CLOSE}`;
      promptText += block;
      if (headlessMessage) headlessMessage += block;
    }
    const runId = req.body.runId || `run-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
    const startedAt = Date.now();
    // Legacy session roots can predate the orchestrator role.
    const fallbackRole = agent.parent_agent_id ? agent.role : 'orchestrator';
    const resolvedProvider = agent.provider || router.getConfig().defaultOrchestrator.provider;
    const resolvedModel = agent.model || router.getConfig().defaultOrchestrator.model;

    const composerKey = `${sess.id}:${req.params.herdrId}`;
    const isBtwWhileWorking = Boolean(req.body.btw) && activeComposerRuns.has(composerKey);
    if (isBtwWhileWorking) {
      const btwBody = `[Additional context while working — incorporate this into your current task without interrupting or restarting]:\n${promptText}`;
      const btwRes = await herdr.sendMessage(req.params.herdrId, btwBody, {
        sessionId: sess.id, role: fallbackRole, ptyRecipe,
        provider: resolvedProvider,
        model: resolvedModel,
        effort: agent.effort ?? undefined,
        cwd: agentCwd(sess),
        allowPermissions: Boolean(req.body.approveOnce),
      }).catch((err: Error) => err);
      if (btwRes instanceof DirectoryError || btwRes instanceof LeadProviderError) throw btwRes;
      if (btwRes instanceof Error) return reply.code(502).send({ error: btwRes.message });
      if (req.body.skillSlug) skillsService.recordRun(req.body.skillSlug, true);
      return {
        output: btwRes.output || 'Queued additional message.',
        pending: true,
        btw: true,
        deliveredVia: btwRes.deliveredVia,
      };
    }

    activeComposerRuns.set(composerKey, (activeComposerRuns.get(composerKey) ?? new Set()).add(runId));
    if (agent && agent.role !== 'orchestrator' && agent.parent_agent_id) {
      emitEvent('hc:message', {
        sessionId: sess.id,
        fromHerdrId: agent.parent_agent_id.split(':').pop() || 'lead',
        toHerdrId: req.params.herdrId,
        agentHerdrId: req.params.herdrId,
        label: `send → ${req.params.herdrId} · ${agent.name}`,
        direction: 'to-agent',
      });
    }
    emitEvent('agent:run:start', {
      sessionId: sess.id,
      herdrId: req.params.herdrId,
      runId,
      startedAt,
      provider: resolvedProvider,
      model: resolvedModel,
    });

    const beforePtyText = await herdr.readTerminalText(req.params.herdrId, 160);

    const res = await herdr.sendMessage(req.params.herdrId, promptText, {
      sessionId: sess.id, role: fallbackRole, ptyRecipe, headlessMessage,
      provider: resolvedProvider,
      model: resolvedModel,
      effort: agent.effort ?? undefined,
      saveImage: saveImage(sess.id, project.domain),
      cwd: agentCwd(sess),
      allowPermissions: Boolean(req.body.approveOnce),
      addDirs: attached.length > 0 ? [attachments.rootDir] : [],
      onActivity: (activity) => {
        emitEvent('agent:run:activity', {
          sessionId: sess.id,
          herdrId: req.params.herdrId,
          runId,
          activity,
        });
      },
    }).catch((err: Error) => err);
    if (res instanceof Error) {
      if (req.body.skillSlug) skillsService.recordRun(req.body.skillSlug, false);
      endComposerRun(composerKey, runId);
      emitEvent('agent:run:done', {
        sessionId: sess.id, herdrId: target, runId, durationMs: Date.now() - startedAt,
        activities: [], output: res.message, status: 'error', deliveredVia: 'hc-pty',
      });
      if (res instanceof DirectoryError || res instanceof LeadProviderError) throw res;
      return reply.code(502).send({ error: res.message });
    }
    if (!slashCommand && !req.body.btw && res.deliveredVia === 'hc-pty') {
      briefedAgents.add(composerKey);
      if (routing) sentRouting.set(composerKey, routing);
    }
    if (req.body.skillSlug) skillsService.recordRun(req.body.skillSlug, true);
    const workingNode = db.upsertAgentRun({
      id: agent.id,
      sessionId: sess.id,
      herdrId: agent.herdr_id,
      parentAgentId: agent.parent_agent_id,
      name: agent.name,
      role: agent.role,
      provider: resolvedProvider,
      model: resolvedModel,
      status: 'working',
      summary: agent.summary,
    });
    emitEvent('agent:updated', { sessionId: sess.id, node: workingNode });

    if (res.deliveredVia === 'hc-pty') {
      const targetHerdrId = req.params.herdrId;
      const initialTurn = res.hcTurn;
      void (async () => {
        try {
          // Give the agent a brief window to transition from idle -> working after hc send.
          if (res.hcStatus !== 'working') {
            for (let i = 0; i < 10; i += 1) {
              await new Promise((r) => setTimeout(r, 250));
              const info = await herdr.getTerminal(targetHerdrId);
              if (!info) break;
              const st = info.status?.state;
              if (
                st === 'working' ||
                st === 'blocked' ||
                st === 'error' ||
                st === 'done' ||
                info.state === 'finished' ||
                (typeof initialTurn === 'number' && typeof info.turn === 'number' && info.turn > initialTurn)
              ) {
                break;
              }
            }
          }

          await herdr.waitForTurn(targetHerdrId, 600);
          // Small settle pause so the final screen lines flush to hc's buffer.
          await new Promise((r) => setTimeout(r, 200));
          const afterPtyText = await herdr.readTerminalText(targetHerdrId, 160);
          const termInfo = await herdr.getTerminal(targetHerdrId);
          const extracted = compactImages(extractPtyTurnOutput(beforePtyText, afterPtyText, promptText), saveImage(sess.id, project.domain));
          const finalStatus = termInfo ? mapHcTerminalStatus(termInfo) : 'idle';
          const finalOutput =
            finalStatus === 'blocked'
              ? formatBlockedStreamNotice(extracted, termInfo?.status?.msg)
              : extracted || termInfo?.status?.msg || 'Completed in PTY.';
          const durationMs = Date.now() - startedAt;

          const estIn = estimateTokens(promptText);
          const estOut = estimateTokens(extracted || finalOutput);
          if (resolvedProvider !== 'codex') db.recordUsageEvent({
            sessionId: sess.id,
            herdrId: targetHerdrId,
            role: agent?.role || 'orchestrator',
            provider: resolvedProvider,
            model: resolvedModel,
            domain: project.domain,
            inputTokens: estIn,
            outputTokens: estOut,
            costUsd: 0,
            durationMs,
            source: 'estimated',
          });

          if (agent) {
            const doneNode = db.upsertAgentRun({
              id: agent.id,
              sessionId: sess.id,
              herdrId: agent.herdr_id,
              parentAgentId: agent.parent_agent_id,
              name: agent.name,
              role: agent.role,
              provider: resolvedProvider,
              model: resolvedModel,
              status: finalStatus,
              summary: (termInfo?.status?.msg || finalOutput).slice(0, 140),
            });
            emitEvent('agent:updated', { sessionId: sess.id, node: doneNode });
          }

          endComposerRun(composerKey, runId);
          emitEvent('agent:run:done', {
            sessionId: sess.id,
            herdrId: targetHerdrId,
            runId,
            durationMs,
            activities: [],
            output: finalOutput,
            status: finalStatus === 'error' ? 'error' : 'done',
            deliveredVia: 'hc-pty',
          });
          emitEvent('agent:steered', { sessionId: sess.id, herdrId: targetHerdrId, output: finalOutput });
        } catch (err) {
          endComposerRun(composerKey, runId);
          emitEvent('agent:run:done', {
            sessionId: sess.id,
            herdrId: targetHerdrId,
            runId,
            durationMs: Date.now() - startedAt,
            activities: [],
            output: (err as Error).message || 'Failed while waiting for PTY output.',
            status: 'error',
            deliveredVia: 'hc-pty',
          });
        }
      })();

      return { ...res, pending: true, runId, attachments: attached };
    }

    const estIn = estimateTokens(promptText);
    const estOut = estimateTokens(res.output);
    if (resolvedProvider !== 'codex') db.recordUsageEvent({
      sessionId: sess.id,
      herdrId: req.params.herdrId,
      role: agent?.role || 'orchestrator',
      provider: resolvedProvider,
      model: resolvedModel,
      domain: project.domain,
      inputTokens: estIn,
      outputTokens: estOut,
      costUsd: 0,
      durationMs: res.durationMs,
      source: 'estimated',
    });

    if (agent) {
      const doneNode = db.upsertAgentRun({
        id: agent.id,
        sessionId: sess.id,
        herdrId: agent.herdr_id,
        parentAgentId: agent.parent_agent_id,
        name: agent.name,
        role: agent.role,
        provider: resolvedProvider,
        model: resolvedModel,
        status: 'idle',
        summary: res.output.slice(0, 140),
      });
      emitEvent('agent:updated', { sessionId: sess.id, node: doneNode });
    }

    endComposerRun(composerKey, runId);
    emitEvent('agent:run:done', {
      sessionId: sess.id,
      herdrId: req.params.herdrId,
      runId,
      durationMs: res.durationMs,
      activities: res.activities,
      needsApproval: res.needsApproval,
      output: res.output,
      deliveredVia: res.deliveredVia,
    });
    emitEvent('agent:steered', { sessionId: req.params.id, herdrId: req.params.herdrId, output: res.output });
    return { ...res, pending: false, runId, attachments: attached };
  }
);

app.get<{ Params: { id: string; herdrId: string } }>(
  '/api/sessions/:id/agents/:herdrId/transcript',
  async (req, reply) => {
    const sess = db.getSession(req.params.id);
    if (!sess) return reply.code(404).send({ error: 'Session not found' });
    const { nodes } = db.listSessionAgents(sess.id);
    const ag = nodes.find((n) => n.herdr_id === req.params.herdrId);
    if (!ag) return { blocks: [] };
    const rich = await readAgentTranscript(sess, ag.provider, ag.herdr_id);
    return { blocks: rich.blocks, mtimeMs: rich.mtimeMs };
  }
);

app.get<{ Params: { id: string; herdrId: string } }>(
  '/api/sessions/:id/agents/:herdrId/prompt',
  async (req, reply) => {
    const sess = db.getSession(req.params.id);
    if (!sess) return reply.code(404).send({ error: 'Session not found' });
    const { nodes } = db.listSessionAgents(sess.id);
    const ag = requireSessionAgent(nodes, req.params.herdrId);
    const term = await herdr.getTerminal(req.params.herdrId);
    const st = term ? mapHcTerminalStatus(term) : 'idle';
    if (st !== 'blocked') {
      return { blocked: false, prompt: null };
    }
    const summary = extractTerminalStatusSummary(term);
    let raw = '';
    try {
      raw = await herdr.readTerminalText(req.params.herdrId, 40);
    } catch {
      // ignore
    }
    const parsed = parseBlockedTerminalPrompt(raw, summary);
    return {
      blocked: true,
      prompt: {
        sessionId: sess.id,
        herdrId: req.params.herdrId,
        agentName: ag.name || ag.role || req.params.herdrId,
        provider: ag.provider || 'claude',
        model: ag.model || '',
        ...parsed,
      },
    };
  }
);

app.post<{
  Params: { id: string; herdrId: string };
  Body: { keys?: string[]; optionLabel?: string; optionKind?: 'approve' | 'deny' | 'neutral' };
}>(
  '/api/sessions/:id/agents/:herdrId/keys',
  async (req, reply) => {
    const sess = db.getSession(req.params.id);
    if (!sess) return reply.code(404).send({ error: 'Session not found' });
    const keys = Array.isArray(req.body?.keys) ? req.body.keys : [];
    if (keys.length === 0) return reply.code(400).send({ error: 'keys array is required' });
    await checkRemoteInput(sess, req.params.herdrId);
    // A card can outlive its dialog; the keys would then land in the running agent.
    const terminal = await herdr.getTerminal(req.params.herdrId);
    if (!terminal || mapHcTerminalStatus(terminal) !== 'blocked') {
      return reply.code(409).send({ error: 'The agent is no longer waiting for this answer.', code: 'not_blocked' });
    }
    const result = await herdr.sendKeys(req.params.herdrId, keys);
    if (!result.ok) return reply.code(400).send({ error: result.output });
    if (req.body?.optionLabel || req.body?.optionKind) {
      const bKey = `${req.params.id}:${req.params.herdrId}`;
      const safeLabel = typeof req.body.optionLabel === 'string' ? req.body.optionLabel.slice(0, 120) : undefined;
      lastPromptActionByKey.set(bKey, {
        resolutionKind: classifyServerPromptResolution(safeLabel, req.body.optionKind),
        optionLabel: safeLabel,
        at: Date.now(),
      });
    }
    return result;
  }
);

app.post<{
  Params: { id: string; herdrId: string };
  Body: { keys?: string[]; text?: string; optionLabel?: string; optionKind?: 'approve' | 'deny' | 'neutral' };
}>(
  '/api/sessions/:id/agents/:herdrId/answer',
  async (req, reply) => {
    const sess = db.getSession(req.params.id);
    if (!sess) return reply.code(404).send({ error: 'Session not found' });
    const { herdrId } = req.params;
    // Only terminals recorded for this session may be typed into.
    if (!db.listSessionAgents(sess.id).nodes.some((n) => n.herdr_id === herdrId)) {
      return reply.code(404).send({ error: 'Agent not found' });
    }
    const keys = Array.isArray(req.body?.keys) ? req.body.keys : [];
    const text = typeof req.body?.text === 'string' ? req.body.text.replace(/[\r\n]+/g, ' ').trim() : '';
    if (keys.length === 0) return reply.code(400).send({ error: 'keys array is required' });
    if (!text || text.length > 4000) return reply.code(400).send({ error: 'text is required (max 4000 chars)' });
    await checkRemoteInput(sess, herdrId);
    const before = await herdr.readTerminalText(herdrId, 40);
    const pressed = await herdr.sendKeys(herdrId, keys);
    if (!pressed.ok) return reply.code(400).send({ error: pressed.output });
    const deadline = Date.now() + 2000;
    let changed = false;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 150));
      if ((await herdr.readTerminalText(herdrId, 40)) !== before) {
        changed = true;
        break;
      }
    }
    if (!changed) {
      return reply.code(409).send({ error: 'Open the PTY to type your answer', code: 'input_not_open' });
    }
    const sent = await herdr.sendLiteralText(herdrId, text);
    if (!sent.ok) return reply.code(400).send({ error: sent.output });
    const settled = await settleTypedAnswer(
      {
        getStatus: async () => {
          const t = await herdr.getTerminal(herdrId);
          return t ? mapHcTerminalStatus(t) : null;
        },
        readText: () => herdr.readTerminalText(herdrId, 12),
        pressEnter: () => herdr.sendKeys(herdrId, ['Enter']),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        now: () => Date.now(),
      },
      text
    );
    // Push the status change to SSE clients right away instead of waiting for the poll loop.
    const freshTerm = await herdr.getTerminal(herdrId);
    if (freshTerm) await syncHcTerminalToSession(freshTerm);
    const bKey = `${req.params.id}:${herdrId}`;
    const safeLabel = typeof req.body?.optionLabel === 'string' ? req.body.optionLabel.slice(0, 120) : undefined;
    lastPromptActionByKey.set(bKey, {
      resolutionKind: classifyServerPromptResolution(safeLabel, req.body?.optionKind),
      optionLabel: safeLabel,
      at: Date.now(),
    });
    return settled.stillBlocked ? { ...sent, stillBlocked: true } : sent;
  }
);

app.post<{ Params: { id: string; herdrId: string } }>(
  '/api/sessions/:id/agents/:herdrId/interrupt',
  async (req, reply) => {
    const sess = db.getSession(req.params.id);
    if (!sess) return reply.code(404).send({ error: 'Session not found' });
    const result = await herdr.interruptTerminal(req.params.herdrId);
    if (!result.ok) return reply.code(400).send({ error: result.output });
    return result;
  }
);

app.get<{ Params: { id: string } }>('/api/sessions/:id/diff', async (req, reply) => {
  const sess = db.getSession(req.params.id);
  if (!sess) return reply.code(404).send({ error: 'Session not found' });
  const project = projectForSession(sess);
  if (!project) return reply.code(sess.workspace_mode === 'directory' ? 409 : 404).send({ error: 'Session project or machine unavailable' });
  return { diff: await workspace.getDiff(project, sess.worktree_path || undefined) };
});

app.get<{ Params: { id: string } }>('/api/sessions/:id/git-status', async (req, reply) => {
  const sess = db.getSession(req.params.id);
  if (!sess) return reply.code(404).send({ error: 'Session not found' });
  const project = projectForSession(sess);
  if (!project) return reply.code(sess.workspace_mode === 'directory' ? 409 : 404).send({ error: 'Session project or machine unavailable' });
  const summary = await workspace.getGitStatusSummary(project, sess.worktree_path || undefined);
  return { status: summary };
});

registerFileRoutes(app, {
  readyDirectory,
  getSession: (id) => db.getSession(id),
  getProject: (id) => projectsById.get(id),
  projectForSession,
  workspace,
});

function sanitizeCommitMessage(raw: string): string {
  // Strip ANSI escape codes and wrapping markdown code fences
  let text = raw
    .replace(/\u001b\[[0-9;]*[a-zA-Z]/g, '')
    .trim();
  const fenceMatch = /^```[a-zA-Z0-9_-]*\n([\s\S]*?)\n```$/m.exec(text);
  if (fenceMatch) {
    text = fenceMatch[1].trim();
  } else {
    text = text.replace(/^```[a-zA-Z0-9_-]*\n?/, '').replace(/\n?```$/, '').trim();
  }

  const forbiddenLine =
    /^\s*(co-authored-by|co-author|assisted-by|generated[- ]with|generated[- ]by|ai[- ]co[- ]author)\s*:/i;
  const aiAttributionLine =
    /^\s*(?:🤖\s*)?(?:generated\s+(?:with|by)|signed-off-by:.*\b(?:claude|anthropic|openai|gemini|antigravity|opencode|copilot|noreply@anthropic\.com)\b)/i;

  const cleanedLines = text
    .split('\n')
    .filter((line) => !forbiddenLine.test(line) && !aiAttributionLine.test(line));

  return cleanedLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function runOneShotAgentPrompt(
  { provider, model, effort }: RouteTarget,
  prompt: string,
  cwd: string,
  sessionId: string
): Promise<string> {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execAsync = promisify(execFile);
  const { buildHcEnv } = await import('./herdr.js');
  const env = buildHcEnv();

  const launch = await herdr.oneShotLaunch(sessionId, provider, cwd);
  // Tag as hub-internal so the lead transcript lookup ignores this run's conversation file.
  prompt = `${INTERNAL_PROMPT_MARKER}\n${prompt}`;

  const trimmed = (model || '').trim();
  const hasExplicitModel = Boolean(trimmed && trimmed !== 'default' && trimmed !== 'auto');
  const effortLaunch = providerRegistry.getProbedEffortLaunch(provider, trimmed, effort, 'run');
  const timeoutMs = 180_000;

  if (provider === 'ollama' && effortLaunch.ollamaBaseUrl && effort !== undefined) {
    // Unverified against a real installation here. Use the same endpoint and model as /api/show.
    const res = await fetch(`${effortLaunch.ollamaBaseUrl}/api/chat`, {
      method: 'POST',
      headers: { ...bearer(providerSecrets.getKey('ollama')), 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: trimmed, messages: [{ role: 'user', content: prompt }], stream: false, think: effort }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`Ollama chat returned HTTP ${res.status}`);
    const result = await res.json() as { message?: { content?: string } };
    return result.message?.content ?? '';
  }

  let cmd = 'agy';
  let args: string[] = [];
  const effortFlags = providerEffortArgs(provider, effort, effortLaunch);

  switch (provider) {
    case 'opencode': {
      cmd = resolveOpencodeBin();
      args = ['run', ...effortFlags];
      if (hasExplicitModel) args.push('-m', trimmed);
      args.push(prompt);
      break;
    }
    case 'claude': {
      cmd = 'claude';
      args = [...effortFlags, '-p', prompt, '--output-format', 'text'];
      if (hasExplicitModel) args.push('--model', trimmed);
      break;
    }
    case 'gemini-neon': {
      cmd = 'agy';
      args = [
        ...effortFlags,
        '-p',
        prompt,
        '--output-format',
        'text',
        '--disable-slash-commands',
        '--model',
        hasExplicitModel ? trimmed : 'gemini-4-neon-medium',
      ];
      break;
    }
    case 'codex': {
      cmd = 'codex';
      args = [...effortFlags, 'exec', ...launch.codexFlags, ...(hasExplicitModel ? ['--model', trimmed] : []), prompt];
      break;
    }
    case 'ollama': {
      cmd = 'ollama';
      args = ['run', hasExplicitModel ? trimmed : 'llama3', prompt];
      break;
    }
  }

  const run = execAsync(cmd, args, {
    cwd: launch.cwd,
    timeout: timeoutMs,
    // `opencode run` can catch SIGTERM and stay alive, so the request and its fallback would never finish.
    killSignal: 'SIGKILL',
    maxBuffer: 4 * 1024 * 1024,
    env,
  });
  // `opencode run` waits for stdin to close before it starts; an open pipe hangs it until the timeout.
  run.child.stdin?.end();
  try {
    return (await run).stdout;
  } catch (err) {
    // execFile's default message repeats the whole prompt; report only what went wrong.
    const { killed, code, stderr } = err as { killed?: boolean; code?: number | string; stderr?: string };
    const detail = killed
      ? `timed out after ${timeoutMs / 1000}s`
      : // eslint-disable-next-line no-control-regex
        (stderr || '').replace(/\x1b\[[0-9;]*m/g, '').trim().slice(-500) || `exit ${code}`;
    throw new Error(`${cmd} failed: ${detail}`);
  }
}

app.get('/api/config/commit-formats', async () => loadCommitFormats(CONFIG_DIR));

app.put('/api/config/commit-formats', async (req, reply) => {
  try {
    return saveCommitFormats(CONFIG_DIR, req.body);
  } catch (err) {
    if (err instanceof TypeError) return reply.code(400).send({ error: err.message });
    throw err;
  }
});

function sessionCommitFormat(sess: SessionRecord, project: ProjectConfig) {
  if (usesVault(sess) && isRemoteSession(sess)) {
    if (sess.project_domain !== project.domain) throw new DirectoryError('domain_changed');
    return remoteCommitFormat(workspace, project, workFolder(sess), CONFIG_DIR);
  }
  return resolveCommitFormat(expandHome(agentCwd(sess)), sess.project_domain ?? project.domain, CONFIG_DIR);
}

app.get<{ Params: { id: string } }>('/api/sessions/:id/vcs/commit-format', async (req, reply) => {
  const sess = db.getSession(req.params.id);
  if (!sess) return reply.code(404).send({ error: 'Session not found' });
  const project = projectForSession(sess);
  if (!project) return reply.code(sess.workspace_mode === 'directory' ? 409 : 404).send({ error: 'Project or machine unavailable' });
  return sessionCommitFormat(sess, project);
});

app.post<{ Params: { id: string }; Body: Partial<RouteTarget> }>(
  '/api/sessions/:id/vcs/generate-commit-message',
  async (req, reply) => {
    const sess = db.getSession(req.params.id);
    if (!sess) return reply.code(404).send({ error: 'Session not found' });
    const project = projectForSession(sess);
    if (!project) return reply.code(sess.workspace_mode === 'directory' ? 409 : 404).send({ error: 'Project or machine unavailable' });
    await readyDirectory(sess);
    const ctx = await workspace.getGitCommitContext(project, sess.worktree_path || undefined);
    if (!ctx.hasChanges) {
      return reply.code(400).send({ error: 'Working tree is clean — nothing to commit.' });
    }

    const exhaustedProviders = await getExhaustedProviders();
    let resolved: ReturnType<AgentRouter['resolveRoute']>;
    try {
      resolved = router.resolveRoute({
        role: 'git-ops',
        taskType: 'git-ops',
        provider: req.body?.provider,
        model: req.body?.model,
        effort: req.body?.effort,
        domain: sess.project_domain ?? project.domain,
        excludedProvider: excludedProvider(sess),
        exhaustedProviders,
      });
    } catch (err) {
      if (!(err instanceof RouteTargetError)) throw err;
      return reply.code(422).send(err.toResponse());
    }

    const cwd = agentCwd(sess);
    const format = await sessionCommitFormat(sess, project);
    const prompt = buildCommitMessagePrompt(format, ctx);
    let active: RouteTarget = resolved;
    let warnings = resolved.warnings;
    let usedFallback = Boolean(resolved.usedFallback);
    let fallbackReason = resolved.fallbackReason;
    let rawOutput = '';
    let primaryErr = '';

    try {
      rawOutput = await runOneShotAgentPrompt(active, prompt, cwd, sess.id);
    } catch (err) {
      if (err instanceof DirectoryError) throw err;
      primaryErr = (err as Error).message || 'Primary git-ops agent failed';
    }

    let message = sanitizeCommitMessage(rawOutput);
    if (!message && resolved.fallback) {
      try {
        active = resolved.fallback;
        usedFallback = true;
        fallbackReason = primaryErr ? `primary failed: ${primaryErr}` : 'primary returned empty output';
        warnings = [`${fallbackReason}. Using ${active.provider}/${active.model}.`, ...router.effortWarnings(active)];
        rawOutput = await runOneShotAgentPrompt(active, prompt, cwd, sess.id);
        message = sanitizeCommitMessage(rawOutput);
      } catch (err) {
        if (err instanceof DirectoryError) throw err;
        return reply.code(502).send({
          error: `Git agent failed (${resolved.provider}/${resolved.model} & fallback ${resolved.fallback.provider}/${resolved.fallback.model}): ${(err as Error).message}`,
        });
      }
    }

    if (!message) {
      return reply.code(502).send({
        error: primaryErr || `Git agent (${active.provider}/${active.model}) returned an empty commit message.`,
      });
    }

    return {
      message,
      formatSource: format.source,
      formatLabel: format.label,
      provider: active.provider,
      model: active.model,
      effort: active.effort,
      warnings: format.warning ? [...warnings, format.warning] : warnings,
      route: resolved.normalizedRole,
      usedFallback,
      fallbackReason,
    };
  }
);

app.get('/api/sessions/vcs/summary', async () => {
  const active = db.listSessions().filter((s) => s.status !== 'archived');
  const entries = await Promise.all(
    active.map(async (sess) => {
      const project = projectForSession(sess);
      if (!project) return [sess.id, null] as const;
      try {
        const overview = await workspace.getVcsOverview(project, sess.worktree_path || undefined, sess.workspace_mode === 'directory');
        const stagedCount = overview.stagedFiles.length;
        const unstagedCount = overview.unstagedCount;
        const unpushedCount = overview.unpushedCommits.length;
        const pushProposalsCount = overview.pushProposals.length;
        const highProposal = overview.pushProposals.find((p) => p.priority === 'high');
        const actionNeeded = pushProposalsCount > 0 || stagedCount > 0 || unstagedCount > 0;
        const parts: string[] = [];
        if (highProposal) parts.push(highProposal.title);
        if (stagedCount > 0) parts.push(`${stagedCount} staged`);
        if (unstagedCount > 0) parts.push(`${unstagedCount} unstaged`);
        if (unpushedCount > 0) parts.push(`${unpushedCount} unpushed commit${unpushedCount === 1 ? '' : 's'}`);
        const priority: 'high' | 'normal' = highProposal || stagedCount > 0 ? 'high' : 'normal';
        return [
          sess.id,
          {
            actionNeeded,
            priority,
            reason: parts.join(' · ') || 'Git action needed',
            stagedCount,
            unstagedCount,
            unpushedCount,
            pushProposalsCount,
          },
        ] as const;
      } catch {
        return [sess.id, null] as const;
      }
    })
  );
  const summary: Record<
    string,
    {
      actionNeeded: boolean;
      priority: 'high' | 'normal';
      reason: string;
      stagedCount: number;
      unstagedCount: number;
      unpushedCount: number;
      pushProposalsCount: number;
    }
  > = {};
  for (const [id, val] of entries) {
    if (val) summary[id] = val;
  }
  return { summary };
});

registerWorktreeRoutes(app, {
  projects: () => Array.from(projectsById.values()),
  sessions: () => db.listSessions(),
  projectForSession,
  workspace,
});

registerVcsRoutes(app, {
  readyDirectory,
  getSession: (id) => db.getSession(id),
  getProject: (id) => projectsById.get(id),
  projectForSession,
  workspace,
});

app.post<{ Params: { id: string }; Body: { action: 'commit' | 'push' | 'merge'; message?: string; branch?: string } }>(
  '/api/sessions/:id/vcs',
  async (req, reply) => {
    const sess = db.getSession(req.params.id);
    if (!sess) return reply.code(404).send({ error: 'Session not found' });
    const project = projectForSession(sess);
    if (!project) return reply.code(sess.workspace_mode === 'directory' ? 409 : 404).send({ error: 'Session project or machine unavailable' });
    await readyDirectory(sess);
    const directoryPush = sess.workspace_mode === 'directory' && req.body.action === 'push';
    const requestedBranch = req.body.branch?.trim();
    if (directoryPush && !requestedBranch) {
      return reply.code(400).send({ error: 'Confirm the current branch before pushing.' });
    }
    if (requestedBranch && (!/^[a-zA-Z0-9._][a-zA-Z0-9._/-]*$/.test(requestedBranch) || requestedBranch.includes('..'))) {
      return reply.code(400).send({ error: 'Invalid branch name' });
    }
    return workspace.runVcsAction(
      project,
      req.body.action,
      directoryPush ? requestedBranch! : requestedBranch || sess.worktree_branch || 'main',
      req.body.message,
      sess.worktree_path || undefined,
      directoryPush
    );
  }
);

app.get<{ Params: { id: string } }>(
  '/api/sessions/:id/vcs/merge-request',
  async (req, reply) => {
    const sess = db.getSession(req.params.id);
    if (!sess) return reply.code(404).send({ error: 'Session not found' });
    const project = projectForSession(sess);
    if (!project) return reply.code(404).send({ error: 'Project not found' });
    if (!sess.worktree_branch || !sess.worktree_path) return { status: null };
    return {
      status: await getMergeRequestStatus(workspace, project, sess.worktree_branch, sess.worktree_path),
    };
  }
);

app.post<{ Params: { id: string }; Body: { title?: string; body?: string } }>(
  '/api/sessions/:id/vcs/merge-request',
  async (req, reply) => {
    const sess = db.getSession(req.params.id);
    if (!sess) return reply.code(404).send({ error: 'Session not found' });
    const project = projectForSession(sess);
    if (!project) return reply.code(404).send({ error: 'Project not found' });
    const title = req.body.title?.trim();
    if (!title) return reply.code(400).send({ error: 'A title is required' });
    if (!sess.worktree_branch || !sess.worktree_path) {
      return reply.code(400).send({ error: 'This session has no worktree branch' });
    }
    try {
      const status = await getMergeRequestStatus(workspace, project, sess.worktree_branch, sess.worktree_path);
      if (!status) return reply.code(409).send({ error: 'Nothing to merge' });
      if (status.blocker) return reply.code(409).send({ error: status.blocker });
      if (status.existing) return reply.code(409).send({ error: `Already open: ${status.existing.url}` });
      return await submitMergeRequest(workspace, project, status, title, req.body.body || '', sess.worktree_path);
    } catch (err) {
      return reply.code(502).send({ error: (err as Error).message });
    }
  }
);

const approvalDeps = (_note: { id: string }, targetSessionId?: string): ApprovalDeps => ({
      vaultDir: vault.store.getVaultDir(),
      proposalEditPath: id => vault.proposalEditPath(id),
      sessions: (noteId) => targetSessionId
        ? [{ id: targetSessionId, title: db.getSession(targetSessionId)?.title || targetSessionId }]
        : vault.activeSessions(noteId).map((id) => ({ id, title: db.getSession(id)?.title || id })),
      lead: async (sessionId) => {
        const lead = getSessionLead(sessionId);
        const term = lead ? await herdr.getTerminal(lead.herdr_id) : null;
        // Addresses get reused, so the terminal must still carry this session's label.
        if (!lead || term?.labels?.session !== sessionId || term.state === 'finished') return null;
        const sess = db.getSession(sessionId);
        if (!sess || !projectForSession(sess) || wrongLaunchFolder(sess, term)) return null;
        return { address: lead.herdr_id, blocked: mapHcTerminalStatus(term) === 'blocked' };
      },
      send: async (address, message) => !(await herdr.sendMessage(address, message)).simulated,
});

const vaultSyncConfigFile = path.join(CONFIG_DIR, 'vault-sync.json');
const vaultSync = (() => {
  const log = (message: string) => app.log.warn(message);
  try {
    return new VaultGitSync(vault, loadVaultSyncConfig(vaultSyncConfigFile), { log });
  } catch (err) {
    const configError = `config/vault-sync.json: ${(err as Error).message}`;
    log(configError);
    return new VaultGitSync(vault, VAULT_SYNC_DEFAULTS, { log, configError });
  }
})();

registerVaultRoutes(app, {
  sync: vaultSync,
  syncConfigFile: vaultSyncConfigFile,
  staleness: stalenessCache,
  retrieval: vaultRetrieval,
  projectName: id => projectsById.get(id)?.name,
  db,
  vault,
  sessionInfo: vaultSessionInfo,
  wiki: { jobs: wikiJobs, past: pastWikiSessions },
  onApproved: (note, targetSessionId) => {
    const result = notifyApproval(note, approvalDeps(note, targetSessionId));
    automationService?.handleInternalEvent('vault:proposal:approved', {
      noteId: note.id,
      proposalId: note.id,
      projectId: note.projectId ?? undefined,
      domain: note.domain,
    });
    return result;
  },
  onFeedback: (note, verdict, feedback, targetSessionId) =>
    notifyFeedback(note, verdict, feedback, approvalDeps(note, targetSessionId)),
});

registerSkillRoutes(app, {
  skillsService,
  draftSkill: async (specs, existing) => {
    const config = router.getConfig();
    if (!config.researchDefault?.provider) {
      throw new SkillHttpError(422, 'Configure a Research provider and model in Agent Routing to draft skills.');
    }
    const describeRoutes = (routes: Record<string, { label?: string; description?: string }>) =>
      Object.entries(routes)
        .filter(([id]) => !router.isHubOnlyRole(id))
        .map(([id, route]) => ({ id, label: route.label || id, description: route.description || '' }));
    const roles = describeRoutes(config.roles);
    const taskRoutes = describeRoutes(config.taskRoutes || {});
    const existingSlugs = skillsService.listSkills().map(skill => skill.slug);
    return draftSkillFromSpecs(specs, existing, roles, taskRoutes, mcpServers, existingSlugs, researchService);
  },
});

const sessionControlFacade: SessionControlFacade = {
  getProject(projectId) {
    const p = projectsById.get(projectId);
    return p ? { id: p.id, domain: p.domain, name: p.name } : null;
  },
  getSession(sessionId) {
    return db.getSession(sessionId) ?? null;
  },
  listSessionsForProject(projectId) {
    return db.listSessions().filter((s) => s.workspace_mode !== 'directory' && s.project_id === projectId);
  },
  listIdleSessions(idleMinutes) {
    const cutoff = Date.now() - idleMinutes * 60_000;
    return db.listSessions().filter((s) => {
      if (s.status !== 'active') return false;
      const updatedMs = Date.parse(s.updated_at);
      if (!Number.isFinite(updatedMs) || updatedMs > cutoff) return false;
      const { nodes } = db.listSessionAgents(s.id);
      return nodes.every((n) => n.status === 'idle' || n.status === 'done');
    });
  },
  async createSession(projectId, opts) {
    const project = projectsById.get(projectId);
    if (!project) throw new Error(`Project "${projectId}" not found.`);
    const id = `sess-${crypto.randomUUID().slice(0, 6)}`;
    resolveLead(project.domain);
    const session = db.createSession({
      id,
      projectId: project.id,
      projectDomain: project.domain,
      title: opts?.title || `${project.name} Automation`,
      worktreeEnabled: false,
      worktreeBranch: null,
      worktreePath: project.type === 'ssh' ? project.path : project.path ? expandHome(project.path) : null,
    });
    emitEvent('session:updated', { sessionId: session.id, status: 'active' });
    return session;
  },
  async unarchiveSession(sessionId) {
    return withSessionTransition(sessionId, async () => {
      const sess = db.getSession(sessionId);
      if (!sess) throw new Error(`Session "${sessionId}" not found.`);
      if (sess.status === 'archived') await resetStoppedAgents(sess);
      db.updateSessionStatus(sessionId, 'active');
      emitEvent('session:updated', { sessionId, status: 'active' });
      return db.getSession(sessionId)!;
    });
  },
  async archiveSession(sessionId) {
    await withSessionTransition(sessionId, async () => {
      const sess = db.getSession(sessionId);
      if (!sess) return;
      await captureSessionHandoff(sess);
      await cleanupSessionProcesses(sessionId);
      db.updateSessionStatus(sessionId, 'archived');
      emitEvent('session:updated', { sessionId, status: 'archived', projectId: sess.project_id, domain: sess.project_domain, workspace_mode: sess.workspace_mode });
    });
  },
  async ensureSessionLeadTerminal(sessionId, opts) {
    const herdrId = await ensureSessionLeadTerminal(sessionId, {
      permissionMode: opts?.permissionMode,
    });
    if (!herdrId) throw new Error(`Failed to start lead terminal for session "${sessionId}".`);
    return herdrId;
  },
  async cleanupSessionProcesses(sessionId) {
    await cleanupSessionProcesses(sessionId);
  },
  async interruptSession(sessionId) {
    const { nodes } = db.listSessionAgents(sessionId);
    await Promise.allSettled(
      nodes
        .filter((n) => n.status === 'working' || n.status === 'blocked')
        .map((n) => herdr.interruptTerminal(n.herdr_id)),
    );
  },
  checkWorktree(sessionId) {
    const sess = db.getSession(sessionId);
    if (!sess) return `Session "${sessionId}" not found.`;
    if (!usesVault(sess) || isRemoteSession(sess)) return null; // Checked on its machine at launch.
    if (sess.worktree_path && !fs.existsSync(sess.worktree_path)) {
      return `Worktree path does not exist: ${sess.worktree_path}`;
    }
    return null;
  },
  async spawnWorker(sessionId, opts) {
    const sess = db.getSession(sessionId);
    if (!sess) throw new Error(`Session "${sessionId}" not found.`);
    const resolved = router.resolveRoute({
      role: opts.role,
      taskType: opts.taskType,
      complexity: opts.complexity,
      provider: opts.provider as ProviderId | undefined,
      model: opts.model,
      effort: opts.effort,
      domain: opts.domain,
    });
    const prompt = opts.skillSlug
      ? withPickedSkill(opts.prompt, opts.skillSlug, opts.domain, skillsService.listSkills(opts.domain), mcpServers,
        checkAutomationConnections(sessionId), false, usesVault(sess))
      : opts.prompt;
    if (prompt === null) {
      throw new Error(`Skill "${opts.skillSlug}" is unavailable or blocked in domain "${opts.domain}".`);
    }
    const leadHerdrId = await ensureSessionLeadTerminal(sessionId);
    if (!leadHerdrId) throw new Error(`Could not resolve lead terminal for session "${sessionId}".`);
    if (!usesVault(sess) || isRemoteSession(sess)) {
      // Use the same worker launch, grants and retry checks as manual delegation.
      const response = await app.inject({
        method: 'POST', url: `/api/sessions/${encodeURIComponent(sessionId)}/spawn`,
        payload: {
          role: opts.role, taskType: opts.taskType, complexity: opts.complexity, task: prompt,
          provider: opts.provider, model: opts.model, effort: opts.effort, fromHerdrId: leadHerdrId,
        },
      });
      const result = response.json();
      if (response.statusCode !== 200 || result.simulated || !result.node) {
        throw new Error(result.message || result.error || 'Worker failed to start');
      }
      return {
        herdrId: result.node.herdr_id, provider: result.node.provider, model: result.node.model,
        effort: result.node.effort ?? undefined, usedFallback: Boolean(result.resolved.usedFallback),
      };
    }
    await herdr.sendMessage(leadHerdrId, prompt);
    return {
      herdrId: leadHerdrId,
      provider: resolved.provider,
      model: resolved.model,
      effort: resolved.effort,
      usedFallback: Boolean(resolved.usedFallback),
    };
  },
  async sendToAgent(sessionId, herdrId, opts) {
    const sess = db.getSession(sessionId);
    if (!sess) throw new Error(`Session "${sessionId}" not found.`);
    const msg = opts.skillSlug
      ? withPickedSkill(opts.message, opts.skillSlug, opts.domain, skillsService.listSkills(opts.domain), mcpServers,
        checkAutomationConnections(sessionId), false, usesVault(sess))
      : opts.message;
    if (msg === null) {
      throw new Error(`Skill "${opts.skillSlug}" is unavailable or blocked in domain "${opts.domain}".`);
    }
    await checkRemoteInput(sess, herdrId);
    await herdr.sendMessage(herdrId, msg);
  },
  async waitForLeadReady(sessionId, herdrId, timeoutSec, signal) {
    const deadline = Date.now() + Math.max(1, timeoutSec) * 1000;
    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      const term = await herdr.getTerminal(herdrId).catch(() => null);
      if (term && term.state !== 'finished' && mapHcTerminalStatus(term) !== 'blocked') {
        return;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  },
  async waitForWorkerDone(sessionId, herdrId, opts) {
    const deadline = Date.now() + Math.max(5, opts.timeoutSec) * 1000;
    while (Date.now() < deadline) {
      if (opts.signal?.aborted) {
        await herdr.interruptTerminal(herdrId).catch(() => {});
        opts.signal.throwIfAborted();
      }
      if (opts.checkLimit?.()) {
        await herdr.interruptTerminal(herdrId).catch(() => {});
        return { status: 'limit_reached', summary: 'Stopped due to token limit', text: '', tokensIn: 0, tokensOut: 0, tokenSource: 'exact' };
      }
      const term = await herdr.getTerminal(herdrId).catch(() => null);
      if (!term || term.state === 'finished') {
        const st = term ? mapHcTerminalStatus(term) : 'done';
        return {
          status: st === 'error' ? 'error' : 'done',
          summary: `Worker ${herdrId} finished (${st})`,
          text: '',
          tokensIn: 0,
          tokensOut: 0,
          tokenSource: 'exact',
        };
      }
      const st = mapHcTerminalStatus(term);
      if (st === 'done' || st === 'idle') {
        return { status: 'done', summary: `Worker ${herdrId} completed`, text: '', tokensIn: 0, tokensOut: 0, tokenSource: 'exact' };
      }
      if (st === 'blocked' || st === 'error') {
        return { status: st, summary: `Worker ${herdrId} entered ${st} state`, text: '', tokensIn: 0, tokensOut: 0, tokenSource: 'exact' };
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
    return { status: 'timeout', summary: `Worker ${herdrId} timed out`, text: '', tokensIn: 0, tokensOut: 0, tokenSource: 'exact' };
  },
};

const automationConfig = loadAutomationConfig();
automationService = new AutomationService({
  db,
  config: automationConfig,
  researchService,
  vaultService: vault,
  skillsService,
  getRouter: () => router,
  getMcpServers: () => mcpServers,
  sessions: sessionControlFacade,
  discord,
  isAgentsBlocked: () => agentsBlocked,
  broadcastEvent: (event, payload) => emitEvent(event, payload),
});

registerAutomationRoutes(app, {
  db,
  automationService,
  researchService,
  skillsService,
  getRouter: () => router,
  getMcpServers: () => mcpServers,
  sessions: sessionControlFacade,
  broadcastEvent: (event, payload) => emitEvent(event, payload),
});

// ---- Research API (Ephemeral Streaming, Saved Topics, Delta Refresh) ----
app.post<{
  Body: {
    modelSlot?: ResearchModelSlot;
    grounding?: ResearchGroundingMode;
    messages?: Array<{ role: 'user' | 'assistant'; content: string; attachments?: ChatAttachment[] }>;
  };
}>('/api/research/ephemeral/stream', async (req, reply) => {
  const messages = Array.isArray(req.body?.messages) ? req.body.messages : [];
  if (messages.length === 0) {
    return reply.code(400).send({ error: 'At least one message is required.' });
  }

  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  const writeEvent = (ev: ResearchSseEvent) => {
    if (res.writableEnded || res.destroyed) return;
    res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
  };

  try {
    await researchService.streamEphemeralTurn(
      {
        modelSlot: req.body?.modelSlot,
        grounding: req.body?.grounding,
        messages,
      },
      writeEvent,
      controller.signal,
    );
  } finally {
    if (!res.writableEnded) res.end();
  }
});

app.get<{
  Querystring: { q?: string; archived?: string; tracked?: string };
}>('/api/research/topics', async (req) => {
  const q = typeof req.query?.q === 'string' ? req.query.q : undefined;
  const archived =
    req.query?.archived === '1' || req.query?.archived === 'true'
      ? true
      : req.query?.archived === '0' || req.query?.archived === 'false'
        ? false
        : undefined;
  const tracked =
    req.query?.tracked === '1' || req.query?.tracked === 'true'
      ? true
      : req.query?.tracked === '0' || req.query?.tracked === 'false'
        ? false
        : undefined;
  return { topics: db.listResearchTopics({ q, archived, tracked }) };
});

app.post<{
  Body: {
    title?: string;
    queryPrompt?: string;
    modelSlot?: ResearchModelSlot;
    provider?: string;
    model?: string;
    groundingEnabled?: boolean;
    trackingEnabled?: boolean;
    pinned?: boolean;
    tags?: string[];
    messages?: Array<{
      role: 'user' | 'assistant' | 'system';
      content: string;
      attachments?: ChatAttachment[];
      citations?: ResearchCitation[];
      searchQueries?: string[];
      provider?: string | null;
      model?: string | null;
      tokensIn?: number;
      tokensOut?: number;
    }>;
  };
}>('/api/research/topics', async (req) => {
  const { topic, messages, runs } = researchService.promoteToTopic(req.body || {});
  return {
    topic: serializeTopic(topic),
    messages: messages.map(serializeMessage),
    runs: runs.map(serializeRun),
  };
});

app.get<{
  Params: { id: string };
  Querystring: { markRead?: string };
}>('/api/research/topics/:id', async (req, reply) => {
  let topic = db.getResearchTopic(req.params.id);
  if (!topic) return reply.code(404).send({ error: 'Research topic not found' });

  if ((req.query?.markRead === '1' || req.query?.markRead === 'true') && topic.unread_updates) {
    topic = db.updateResearchTopic(topic.id, { unreadUpdates: false, touchUpdatedAt: false }) || topic;
    emitEvent('research:topic:updated', { topicId: topic.id, action: 'read' });
  }

  return {
    topic: serializeTopic(topic),
    messages: db.listResearchMessages(topic.id).map(serializeMessage),
    runs: db.listResearchRuns(topic.id).map(serializeRun),
  };
});

app.patch<{
  Params: { id: string };
  Body: {
    title?: string;
    queryPrompt?: string;
    trackingEnabled?: boolean;
    pinned?: boolean;
    archived?: boolean;
    modelSlot?: ResearchModelSlot;
    groundingEnabled?: boolean;
    tags?: string[];
    briefMarkdown?: string;
    automationMeta?: ResearchAutomationMeta;
  };
}>('/api/research/topics/:id', async (req, reply) => {
  const body = req.body || {};
  const previousBrief = typeof body.briefMarkdown === 'string' ? db.getResearchTopic(req.params.id)?.brief_markdown : undefined;
  const updated = db.updateResearchTopic(req.params.id, {
    title: typeof body.title === 'string' ? body.title.trim() : undefined,
    queryPrompt: typeof body.queryPrompt === 'string' ? body.queryPrompt : undefined,
    trackingEnabled: typeof body.trackingEnabled === 'boolean' ? body.trackingEnabled : undefined,
    pinned: typeof body.pinned === 'boolean' ? body.pinned : undefined,
    archived: typeof body.archived === 'boolean' ? body.archived : undefined,
    modelSlot: body.modelSlot === 'primary' || body.modelSlot === 'secondary' ? body.modelSlot : undefined,
    groundingEnabled: typeof body.groundingEnabled === 'boolean' ? body.groundingEnabled : undefined,
    tags: Array.isArray(body.tags) ? body.tags.filter((t): t is string => typeof t === 'string') : undefined,
    briefMarkdown: typeof body.briefMarkdown === 'string' ? body.briefMarkdown : undefined,
    automationMeta: body.automationMeta && typeof body.automationMeta === 'object' ? body.automationMeta : undefined,
  });
  if (!updated) return reply.code(404).send({ error: 'Research topic not found' });
  if (body.modelSlot) {
    researchService.syncTopicModels();
    Object.assign(updated, db.getResearchTopic(updated.id));
  }
  if (previousBrief !== undefined && updated.brief_markdown.trim() && updated.brief_markdown !== previousBrief) {
    discord.brief({
      kind: 'topic_refreshed', topicId: updated.id, title: updated.title,
      // No body: the whole brief has mostly been read already.
      provider: updated.provider, model: updated.model,
    });
  }
  emitEvent('research:topic:updated', { topicId: updated.id, action: 'updated' });
  return { topic: serializeTopic(updated) };
});

type ResearchMessageParams = { id: string; messageId: string };

app.patch<{
  Params: ResearchMessageParams;
  Body: { content: string };
}>('/api/research/topics/:id/messages/:messageId', async (req, reply) => {
  const { id, messageId } = req.params;
  if (typeof req.body?.content !== 'string') {
    return reply.code(400).send({ error: 'Message content must be a string' });
  }
  if (!db.updateResearchMessageContent(id, messageId, req.body.content)) {
    return reply.code(404).send({ error: 'Research message not found' });
  }
  emitEvent('research:topic:updated', { topicId: id, action: 'updated' });
  return { ok: true, topic: serializeTopic(db.getResearchTopic(id)!) };
});

app.delete<{ Params: ResearchMessageParams }>('/api/research/topics/:id/messages/:messageId', async (req, reply) => {
  const { id, messageId } = req.params;
  if (!db.deleteResearchMessagesFrom(id, messageId)) {
    return reply.code(404).send({ error: 'Research message not found' });
  }
  emitEvent('research:topic:updated', { topicId: id, action: 'updated' });
  return { ok: true, topic: serializeTopic(db.getResearchTopic(id)!) };
});

app.delete<{ Params: { id: string } }>('/api/research/topics/:id', async (req, reply) => {
  const deleted = db.deleteResearchTopic(req.params.id);
  if (!deleted) return reply.code(404).send({ error: 'Research topic not found' });
  emitEvent('research:topic:updated', { topicId: req.params.id, action: 'deleted' });
  return { ok: true, id: req.params.id };
});

app.post<{
  Params: { id: string };
  Body: {
    content?: string;
    prompt?: string;
    attachments?: ChatAttachment[];
    provider?: string;
    model?: string;
    grounding?: ResearchGroundingMode;
  };
}>('/api/research/topics/:id/messages/stream', async (req, reply) => {
  const topic = db.getResearchTopic(req.params.id);
  if (!topic) return reply.code(404).send({ error: 'Research topic not found' });

  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort();
  });

  const writeEvent = (ev: ResearchSseEvent) => {
    if (res.writableEnded || res.destroyed) return;
    res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
  };

  try {
    await researchService.streamTopicTurn(
      req.params.id,
      {
        prompt: (req.body?.content ?? req.body?.prompt ?? '').trim(),
        attachments: req.body?.attachments,
        provider: req.body?.provider,
        model: req.body?.model,
        grounding: req.body?.grounding,
      },
      writeEvent,
      controller.signal,
    );
  } finally {
    if (!res.writableEnded) res.end();
  }
});

app.post<{
  Params: { id: string };
  Body: {
    trigger?: 'manual' | 'automation';
    queryOverride?: string;
    provider?: string;
    model?: string;
  };
}>('/api/research/topics/:id/refresh', async (req, reply) => {
  try {
    const result = await researchService.refreshTopic(req.params.id, req.body || {});
    return {
      topic: serializeTopic(result.topic),
      run: serializeRun(result.run),
      message: result.message && serializeMessage(result.message),
    };
  } catch (err) {
    if (err instanceof ResearchNotFoundError) {
      return reply.code(404).send({ error: err.message });
    }
    if (err instanceof ResearchConflictError) {
      return reply.code(409).send({ error: err.message });
    }
    return reply.code(500).send({ error: redactSecrets(err instanceof Error ? err.message : String(err)) });
  }
});

app.post<{
  Params: { id: string; runId: string };
}>('/api/research/topics/:id/runs/:runId/cancel', async (req, reply) => {
  const cancelled = researchService.cancelRun(req.params.id, req.params.runId);
  if (!cancelled) {
    return reply.code(404).send({ error: 'Active refresh run not found' });
  }
  return { ok: true, topicId: req.params.id, runId: req.params.runId };
});

app.post<{
  Params: { id: string };
}>('/api/research/topics/:id/export-note', async (req, reply) => {
  try {
    const exported = researchService.exportTopicToVault(req.params.id);
    return exported;
  } catch (err) {
    if (err instanceof ResearchNotFoundError) {
      return reply.code(404).send({ error: err.message });
    }
    return reply.code(500).send({ error: redactSecrets(err instanceof Error ? err.message : String(err)) });
  }
});

app.get('/ws/events', { websocket: true }, (socket) => {
  // The next poll sends this socket fresh snapshots. A client that missed the sync closing a lead's turn
  // would otherwise show it as "Working..." for good, since an unchanged transcript is not sent again.
  eventClients.add(socket);
  socket.send(JSON.stringify({ event: 'connected', ts: Date.now() }));
  socket.on('close', () => eventClients.delete(socket));
});

/** Who may attach to an hc terminal. `sess` is set for a remote session's terminal. */
async function checkHcTarget(address: string) {
  const terminal = await herdr.getTerminal(address, { timeout: 5000, inspectPrompt: false });
  if (!terminal || terminal.address !== address) {
    throw new Error('Could not verify the terminal with hc get. Reconnect to retry.');
  }
  const owner = terminal.labels?.session ?? db.findAgentByHerdrId(address)?.session_id;
  const sess = owner && db.getSession(owner);
  if (!sess || !isRemoteSession(sess)) return { terminal, sess: undefined };
  if (!projectForSession(sess)) throw new Error('Session project or machine unavailable');
  if (terminal.labels?.session !== sess.id) throw new Error('Cannot verify terminal ownership');
  return { terminal, sess };
}

app.get<{ Params: { herdrId: string } }>('/ws/hc/:herdrId', { websocket: true }, async (socket, req) => {
  const address = req.params.herdrId;
  await terminals.attachHerdrTerminal(address, socket, async () => {
    const { terminal, sess } = await checkHcTarget(address);
    if (!sess) return () => true;
    if (wrongLaunchFolder(sess, terminal)) return () => false;
    // Spaces may drop the project while the browser keeps this socket open.
    return () => {
      if (projectForSession(sess)) return true;
      shellFailure(socket, 'Session project or machine unavailable');
      return false;
    };
  });
});

function shellFailure(socket: WebSocket, message: string) {
  if (socket.readyState !== 1) return;
  socket.send(JSON.stringify({ type: 'data', data: `\r\n[${message}]\r\n` }));
  // XtermPane treats a close without an exit frame as a transient transport failure.
  socket.send(JSON.stringify({ type: 'exit', exitCode: 1 }));
  socket.close(1000, 'Session shell unavailable');
}

app.get<{ Params: { sessionId: string } }>('/ws/terminal/:sessionId', { websocket: true }, async (socket, req) => {
  const sess = db.getSession(req.params.sessionId);
  if (!sess) return shellFailure(socket, 'Unknown session');
  const project = projectForSession(sess);
  if (!project) return shellFailure(socket, 'Session project or machine unavailable');
  const missing = usesVault(sess) && project.type === 'local' && missingWorktreeError(sess.worktree_path, sess.worktree_branch);
  if (missing) return shellFailure(socket, missing);
  try {
    if (agentsBlocked) throw new Error('Agents blocked');
    const launchCwd = await shellLaunch(sess);
    if (agentsBlocked) throw new Error('Agents blocked');
    await terminals.attachSession(sess.id, project, sess.worktree_path, socket, launchCwd);
  } catch (err) {
    shellFailure(socket, err instanceof Error ? err.message : 'Session terminal unavailable');
  }
});

app.post<{ Params: { id: string }; Body: { text?: string; execute?: boolean } }>(
  '/api/sessions/:id/terminal/write',
  async (req, reply) => {
    const sess = db.getSession(req.params.id);
    if (!sess) return reply.code(404).send({ error: 'Session not found' });
    const text = (req.body?.text || '').replace(/\r\n/g, '\n');
    if (!text.trim()) return reply.code(400).send({ error: 'text is required' });
    const project = projectForSession(sess);
    if (!project) return reply.code(sess.workspace_mode === 'directory' ? 409 : 404).send({ error: 'Session project or machine unavailable' });
    const payload = req.body?.execute ? `${text.trimEnd()}\r` : text.trimEnd();
    const launchCwd = await shellLaunch(sess);
    if (agentsBlocked) return reply.code(423).send({ error: 'Agents blocked' });
    await terminals.writeToSession(sess.id, project, sess.worktree_path, payload, launchCwd);
    return { ok: true };
  }
);

const refuse = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};
registerCaptureRoutes(app, {
  captures,
  blocked: () => agentsBlocked,
  // The same checks as the websocket route that shows this terminal.
  async authorize(kind, id) {
    if (kind === 'shell') {
      const sess = db.getSession(id) ?? refuse(404, 'Unknown session');
      const project = projectForSession(sess) ?? refuse(409, 'Session project or machine unavailable');
      const missing = usesVault(sess) && project.type === 'local' && missingWorktreeError(sess.worktree_path, sess.worktree_branch);
      if (missing) refuse(409, missing);
      if (agentsBlocked) refuse(423, 'Agents blocked');
      return { pty: false };
    }
    const terminal = await herdr.getTerminal(id, { timeout: 5000, inspectPrompt: false });
    if (!terminal || terminal.address !== id) refuse(404, 'Unknown terminal');
    if (terminal && isPty(terminal)) {
      if (agentsBlocked) refuse(423, 'PTY attach is blocked');
      await onPtyEvent.checkTarget(id);
      return { pty: true };
    }
    await checkHcTarget(id);
    return { pty: false };
  },
  source(kind, id) {
    if (kind === 'hc') return hcCaptureSource(id, herdr);
    return async sink => ({
      stop: terminals.captureSession(id, sink) ?? refuse(409, 'Open the session shell before starting a capture'),
    });
  },
});

app.get('/ws/deps-terminal', { websocket: true }, (socket) => {
  terminals.attachDependencyTerminal(socket, ROOT_DIR, depsManager.terminalCommands());
});

app.get('/ws/tmux', { websocket: true }, async (socket) => {
  await terminals.attachGlobalTmux(socket);
});


// ---- Serve built apps/web/dist for single-port production / Tailscale Serve ----
const WEB_DIST_DIR = path.join(ROOT_DIR, "apps/web/dist");
if (fs.existsSync(WEB_DIST_DIR)) {
  const serveApp = staticApp(WEB_DIST_DIR, appPageCsp);
  app.setNotFoundHandler((req, reply) => {
    // A missing plugin file is a 404, never the app page.
    if (req.method !== "GET" || req.url.startsWith("/api/") || req.url.startsWith("/ws/") ||
        req.url.startsWith(ASSET_PREFIX.slice(0, -1))) {
      return reply.code(404).send({ error: "Not found" });
    }
    return serveApp(req, reply);
  });
}

/** An unhandled rejection would end the hub. */
const warnHcEvent = (err: unknown) => app.log.warn({ err }, 'Could not apply an hc event');

const startHcEvents = () => herdr.startEventStream((ev) => {
  onPtyEvent(ev);
  if (ev.type === 'snapshot' && ev.terminals) {
    reconcileMissingAgents(ev.terminals);
    for (const term of ev.terminals) {
      syncHcTerminalToSession(term).catch(warnHcEvent);
    }
    return;
  }
  if (ev.type === 'created' && ev.data) {
    syncHcTerminalToSession(ev.data as unknown as HcTerminalInfo).catch(warnHcEvent);
    return;
  }
  if (ev.terminal && (ev.type === 'status' || ev.type === 'finished' || ev.type === 'restarted' || ev.type === 'title' || ev.type === 'labels')) {
    herdr.getTerminal(ev.terminal).then((term) => {
      if (term) return syncHcTerminalToSession(term);
    }).catch(warnHcEvent);
    return;
  }
  if (ev.type === 'removed' && ev.terminal) {
    const existing = db.findAgentByHerdrId(ev.terminal);
    // Lead records survive external terminal removal, but their acknowledgement must not.
    if (existing?.role === 'orchestrator') mcpAccess.revoke(existing.id, existing.session_id);
    if (existing?.role === 'orchestrator' && existing.error_acked_at) {
      db.setErrorAck(existing.id, false);
    } else if (existing && existing.role !== 'orchestrator') {
      db.deleteAgentRun(existing.id);
      emitEvent('session:agents:refresh', { sessionId: existing.session_id });
    }
  }
});

async function auditLocalProjects() {
  for (const project of projectsById.values()) {
    if (project.type !== 'local') continue;
    const { domain, id: projectId } = project;
    try {
      const { flagged } = await auditProjectDrift({ db, vault, staleness: stalenessCache, domain, projectId });
      if (flagged.length) app.log.info({ domain, projectId, flagged: flagged.length }, 'Vault memory needs review');
    } catch {
      // A project may be unavailable. Continue with the others and retry next cycle.
    }
  }
}
let driftAudit: Promise<void> | undefined;
const driftAuditTimer = setInterval(() => {
  driftAudit ??= auditLocalProjects().finally(() => { driftAudit = undefined; });
}, 6 * 60 * 60 * 1000);
driftAuditTimer.unref();

let transcriptLinkTimer: ReturnType<typeof setInterval>;
let stopHcEvents: (() => void) | undefined;
let reconcileRetry: NodeJS.Timeout | undefined;
let noticeTimer: NodeJS.Timeout | undefined;

app.addHook('onClose', async () => {
  clearInterval(discordSummaryTimer);
  clearInterval(leadPtyStreamPoller);
  for (const { timer } of subagentWatches.values()) clearInterval(timer);
  subagentWatches.clear();
  usageLimits.stopBackgroundPolling();
  stopHcEvents?.();
  clearInterval(noticeTimer);
  clearTimeout(reconcileRetry);
  clearInterval(transcriptLinkTimer);
  clearInterval(driftAuditTimer);
  await driftAudit;
  await wikiJobs.stop();
  await automationService?.stop();
  unsubscribeEmbeddings();
  vaultEmbeddings.dispose();
  vaultRetrieval.dispose();
  stalenessCache.dispose();
  await vaultSync.stop();
  vault.stop();
  skillsService.stop();
});

await app.listen({ host: HUB_HOST, port: HUB_PORT });
captures.cleanOrphans();
mcpLaunches.cleanupUnbound();
stopHcEvents = startHcEvents();
async function reconcileMcpTerminals() {
  try {
    await mcpLaunches.reconcile(() => herdr.listTerminals(true, true));
  } catch {
    app.log.warn('Could not verify MCP terminals. Retrying in 10 seconds.');
    reconcileRetry = setTimeout(reconcileMcpTerminals, 10_000).unref();
  }
}
await reconcileMcpTerminals();
noticeTimer = setInterval(deliverMcpNotices, 3000).unref();
skillsService.init();
automationService?.init();
automationService?.start();
// After listen, so a second hub that fails to bind never migrates or writes the vault.
// A failed init leaves the vault unwatched: ingesting before the import finished would drop approvals.
try {
  // Before anything reads the vault: finish or undo a sync that a stopped hub left half way.
  try {
    vaultSync.recover();
  } catch (err) {
    app.log.error(`vault sync recovery failed: ${(err as Error).message}`);
  }
  vault.init();
  vault.start();
  vaultSync.start();
  wikiJobs.start();
  transcriptLinkTimer = setInterval(() => {
    scanTranscriptsForNotes().catch((err: unknown) => {
      app.log.warn(`vault transcript scan: ${(err as Error).message}`);
    });
  }, 3000);
  transcriptLinkTimer.unref?.();
} catch (err) {
  app.log.error(`vault init failed: ${(err as Error).message}`);
}
console.log(`==> niu-heimar Hub (herdr-core) listening on http://${HUB_HOST}:${HUB_PORT}`);

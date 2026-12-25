import React, { useMemo, useState } from 'react';
import { Archive, ChevronDown, ChevronRight, Folder, GitBranch, Plus, Search, X } from 'lucide-react';
import type { ThemeTokens } from '../../theme';
import { directoryLabel } from '../../lib/sessionProject';
import type { DomainName, ProjectConfig, SessionRecord, WorkspaceMachine } from '../../types';
import { LiveText } from '../../lib/liveText';

export interface MobileSessionAttention {
  terminated?: boolean;
  waiting?: boolean;
  working?: boolean;
  error?: boolean;
}

export interface MobileSessionsListProps {
  domains: DomainName[];
  activeDomain: DomainName;
  onSelectDomain: (domain: DomainName) => void;
  projects: ProjectConfig[];
  machines?: WorkspaceMachine[];
  sessions: SessionRecord[];
  activeSessionId: string | null;
  sessionAttention?: Record<string, MobileSessionAttention>;
  onSelectSession: (sessionId: string) => void;
  onNewSession: (projectId?: string) => void;
  t: ThemeTokens;
}

function getSessionTimestamp(session: SessionRecord): number {
  const raw = session.last_active_at || session.updated_at || session.created_at;
  if (!raw) return 0;
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function getSessionDescription(session: SessionRecord): string {
  // Match desktop getSessionBrief: ignore older auto-generated summaries (description_locked === 0).
  if (session.description_locked === 0) return '';
  return (session.description || '').trim();
}

function formatRelativeTime(session: SessionRecord): string {
  const ts = getSessionTimestamp(session);
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d`;
  return `${Math.floor(diffDay / 30)}mo`;
}

function resolveStatusDot(
  attention: MobileSessionAttention | undefined,
  t: ThemeTokens
): { color: string; pulse: boolean; label: string } {
  if (attention?.error) {
    return { color: t.red, pulse: false, label: 'Error' };
  }
  if (attention?.waiting) {
    return { color: t.yellow, pulse: false, label: 'Waiting for input' };
  }
  if (attention?.terminated) {
    return { color: t.yellow, pulse: false, label: 'Agent terminated, restart needed' };
  }
  if (attention?.working) {
    return { color: t.blue, pulse: true, label: 'Working' };
  }
  return { color: t.border, pulse: false, label: 'Idle' };
}

export function MobileSessionsList({
  domains,
  activeDomain,
  onSelectDomain,
  projects,
  machines = [],
  sessions,
  activeSessionId,
  sessionAttention = {},
  onSelectSession,
  onNewSession,
  t,
}: MobileSessionsListProps) {
  const [query, setQuery] = useState('');
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});

  const [showArchived, setShowArchived] = useState(false);

  const normalizedQuery = query.trim().toLowerCase();

  const domainProjects = useMemo(() => {
    const matching = projects.filter((p) => p.domain === activeDomain);
    return matching.length > 0 || projects.some((p) => p.domain !== activeDomain)
      ? matching
      : projects;
  }, [projects, activeDomain]);

  const archivedCount = useMemo(() => {
    const ids = new Set(domainProjects.map((p) => p.id));
    return sessions.filter((s) => s.status === 'archived' && (s.workspace_mode === 'directory' ? s.project_domain === activeDomain : ids.has(s.project_id))).length;
  }, [sessions, domainProjects, activeDomain]);

  const projectGroups = useMemo(() => {
    const sessionsByProject = new Map<string, SessionRecord[]>();
    for (const session of sessions) {
      // The open session stays listed, so the current selection is never missing.
      if (session.status === 'archived' && !showArchived && session.id !== activeSessionId) continue;
      const directory = session.workspace_mode === 'directory';
      if (directory && session.project_domain !== activeDomain) continue;
      const groupId = directory ? '' : session.project_id;
      const list = sessionsByProject.get(groupId);
      if (list) {
        list.push(session);
      } else {
        sessionsByProject.set(groupId, [session]);
      }
    }

    const groups: Array<{ project: Pick<ProjectConfig, 'id' | 'name'>; sessions: SessionRecord[] }> = [];

    for (const project of [...domainProjects, { id: '', name: 'No workspace' }]) {
      const projectSessions = (sessionsByProject.get(project.id) || []).slice().sort((a, b) => {
        return getSessionTimestamp(b) - getSessionTimestamp(a);
      });

      if (!normalizedQuery) {
        groups.push({ project, sessions: projectSessions });
        continue;
      }

      const projectMatches = project.name.toLowerCase().includes(normalizedQuery);
      const filteredSessions = projectMatches
        ? projectSessions
        : projectSessions.filter((s) => {
            const title = (s.title || '').toLowerCase();
            const desc = getSessionDescription(s).toLowerCase();
            const branch = (s.worktree_branch || '').toLowerCase();
            return (
              (s.workspace_mode === 'directory' && [s.worktree_path, directoryLabel(s, machines)].join(' ').toLowerCase().includes(normalizedQuery)) ||
              title.includes(normalizedQuery) ||
              desc.includes(normalizedQuery) ||
              branch.includes(normalizedQuery)
            );
          });

      if (projectMatches || filteredSessions.length > 0) {
        groups.push({ project, sessions: filteredSessions });
      }
    }

    return groups;
  }, [domainProjects, sessions, normalizedQuery, showArchived, activeSessionId, activeDomain, machines]);

  const toggleProject = (projectId: string) => {
    setCollapsedProjects((prev) => ({ ...prev, [projectId]: !prev[projectId] }));
  };

  return (
    <div className="flex flex-col min-h-full">
      {/* Domain switcher */}
      {domains.length > 1 && (
        <div
          className="px-3 pt-3 pb-2 border-b"
          style={{ borderColor: t.borderSubtle }}
        >
          <div
            className="grid gap-1 p-1 rounded-lg"
            style={{
              gridTemplateColumns: `repeat(${domains.length}, minmax(0, 1fr))`,
              backgroundColor: t.bgMain,
            }}
            role="tablist"
            aria-label="Workspace domains"
          >
            {domains.map((domain) => {
              const active = domain === activeDomain;
              return (
                <button
                  key={domain}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onSelectDomain(domain)}
                  className="min-h-[36px] px-2 rounded-md text-[11px] font-semibold tracking-wide truncate transition-colors"
                  style={{
                    backgroundColor: active ? t.bgElevated : 'transparent',
                    color: active ? t.blue : t.textSecondary,
                  }}
                >
                  {domain}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Search + New Session row */}
      <div
        className="px-3 py-2.5 flex items-center gap-2 border-b"
        style={{ borderColor: t.borderSubtle }}
      >
        <div
          className="flex-1 min-w-0 h-10 px-2.5 rounded-lg border flex items-center gap-2"
          style={{
            backgroundColor: t.bgMain,
            borderColor: t.border,
          }}
        >
          <Search size={15} style={{ color: t.textMuted }} className="shrink-0" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter sessions..."
            aria-label="Filter projects and sessions"
            className="w-full min-w-0 bg-transparent outline-none"
            style={{
              color: t.textPrimary,
              fontSize: 'max(16px, var(--niu-font-size, 12px))',
            }}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="w-6 h-6 shrink-0 rounded flex items-center justify-center"
              style={{ color: t.textMuted }}
            >
              <X size={14} />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => onNewSession()}
          aria-label="New session"
          className="h-10 px-3 shrink-0 rounded-lg font-medium text-[12px] flex items-center gap-1.5 active:opacity-80 transition-opacity"
          style={{
            backgroundColor: t.blue,
            color: t.isLight ? '#ffffff' : t.bgChrome,
          }}
        >
          <Plus size={16} strokeWidth={2.2} />
          <span>New</span>
        </button>
      </div>

      {/* Grouped project & session list */}
      <div className="flex-1 py-1.5">
        {projectGroups.length === 0 ? (
          <div
            className="px-4 py-8 text-center text-[12px]"
            style={{ color: t.textMuted }}
          >
            {normalizedQuery
              ? 'No matching projects or sessions.'
              : 'No projects in this domain.'}
          </div>
        ) : (
          projectGroups.map(({ project, sessions: projectSessions }) => {
            const isCollapsed = !normalizedQuery && Boolean(collapsedProjects[project.id]);
            return (
              <section key={project.id} className="mb-1">
                {/* Project header row */}
                <div className="px-2 flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => toggleProject(project.id)}
                    aria-expanded={!isCollapsed}
                    className="flex-1 min-w-0 min-h-[44px] px-2 rounded-md flex items-center gap-2 text-left niu-hover-surface active:opacity-80"
                  >
                    {isCollapsed ? (
                      <ChevronRight size={15} style={{ color: t.textMuted }} className="shrink-0" />
                    ) : (
                      <ChevronDown size={15} style={{ color: t.textMuted }} className="shrink-0" />
                    )}
                    <Folder size={15} style={{ color: t.textSecondary }} className="shrink-0" />
                    <span
                      className="min-w-0 flex-1 truncate text-[12px] font-semibold"
                      style={{ color: t.textPrimary }}
                    >
                      {project.name}
                    </span>
                    <span
                      className="text-[11px] shrink-0 tabular-nums"
                      style={{ color: t.textMuted }}
                    >
                      {projectSessions.length}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => onNewSession(project.id)}
                    aria-label={`New session in ${project.name}`}
                    className="w-10 h-10 shrink-0 rounded-md flex items-center justify-center niu-hover-surface active:opacity-80"
                    style={{ color: t.textSecondary }}
                  >
                    <Plus size={16} strokeWidth={2} />
                  </button>
                </div>

                {/* Sessions inside project */}
                {!isCollapsed && (
                  <div className="px-2 space-y-0.5">
                    {projectSessions.length === 0 ? (
                      <div
                        className="pl-9 pr-3 py-2 text-[11px]"
                        style={{ color: t.textMuted }}
                      >
                        No sessions yet
                      </div>
                    ) : (
                      projectSessions.map((session) => {
                        const active = session.id === activeSessionId;
                        const isArchived = session.status === 'archived';
                        const dot = resolveStatusDot(sessionAttention[session.id], t);
                        const description = getSessionDescription(session);
                        const relTime = formatRelativeTime(session);

                        return (
                          <button
                            key={session.id}
                            type="button"
                            onClick={() => onSelectSession(session.id)}
                            aria-current={active ? 'true' : undefined}
                            className={`w-full min-h-[44px] pl-3.5 pr-3 py-2 rounded-lg flex items-center gap-2.5 text-left transition-colors active:opacity-80 ${
                              isArchived && !active ? 'opacity-75' : ''
                            }`}
                            style={{
                              backgroundColor: active ? t.bgElevated : 'transparent',
                              borderLeft: `2px solid ${active ? t.blue : 'transparent'}`,
                            }}
                          >
                            <span
                              title={isArchived ? 'Archived' : dot.label}
                              aria-label={isArchived ? 'Archived session' : dot.label}
                              className="w-3.5 shrink-0 flex items-center justify-center"
                            >
                              {isArchived ? (
                                <Archive size={13} style={{ color: t.textMuted }} />
                              ) : (
                                <span
                                  className={`w-2 h-2 rounded-full ${dot.pulse ? 'animate-pulse' : ''}`}
                                  style={{ backgroundColor: dot.color }}
                                />
                              )}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div
                                className="truncate text-[12px] leading-snug"
                                style={{
                                  color: active ? t.textPrimary : t.textSecondary,
                                  fontWeight: active ? 600 : 400,
                                }}
                              >
                                {session.title || 'Untitled session'}
                              </div>
                              {session.workspace_mode === 'directory' && (
                                <div className="truncate text-[11px]" style={{ color: t.textMuted }} title={session.worktree_path || undefined}>
                                  {directoryLabel(session, machines)}
                                </div>
                              )}
                              {description && (
                                <div
                                  className="mt-0.5 truncate text-[11px] leading-snug italic"
                                  style={{ color: t.textMuted }}
                                  title={description}
                                >
                                  {description}
                                </div>
                              )}
                              {session.worktree_branch && (
                                <div
                                  className="mt-0.5 flex items-center gap-1 text-[10px] truncate"
                                  style={{ color: t.textMuted }}
                                >
                                  <GitBranch size={10} className="shrink-0" />
                                  <span className="truncate">{session.worktree_branch}</span>
                                </div>
                              )}
                            </div>
                            {relTime && (
                              <span
                                className="shrink-0 text-[10px] tabular-nums"
                                style={{ color: t.textMuted }}
                              >
                                <LiveText read={() => formatRelativeTime(session)} />
                              </span>
                            )}
                          </button>
                        );
                      })
                    )}
                  </div>
                )}
              </section>
            );
          })
        )}

        {archivedCount > 0 && (
          <div className="px-2 pt-1">
            <button
              type="button"
              onClick={() => setShowArchived((v) => !v)}
              aria-pressed={showArchived}
              className="w-full min-h-[44px] px-2 rounded-md flex items-center gap-2 text-left text-[11px] niu-hover-surface active:opacity-80"
              style={{ color: t.textMuted }}
            >
              <Archive size={13} className="shrink-0" />
              {showArchived ? 'Hide archived' : 'Show archived'} ({archivedCount})
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

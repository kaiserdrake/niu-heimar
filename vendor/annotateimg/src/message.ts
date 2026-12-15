import type { AgentTarget, PluginHost } from '@9hub/plugin-sdk';
import { numberedMarks, type Size, type Mark } from './shapes';

export const ANNOTATION_PREFIX = '[Page annotation]';

export function annotationMessage(size: Size, marks: Mark[], page = '', instruction = '', skillSlug?: string) {
  if (!marks.length && !instruction.trim() && !skillSlug) throw new Error('Add a mark or an instruction.');
  const lines = [
    `${ANNOTATION_PREFIX} The attached screenshot (${size.width}x${size.height} px) has ${marks.length} numbered mark${marks.length === 1 ? '' : 's'}.`,
  ];
  if (instruction.trim()) lines.push(`Instruction: ${instruction.trim()}`);
  if (page.trim()) lines.push(`Page: ${page.trim()}`);
  if (marks.length) lines.push('');
  for (const m of numberedMarks(marks)) {
    const pos = `x=${m.x} y=${m.y}`;
    const label = m.kind === 'box' ? `Box at ${pos} w=${m.width} h=${m.height}`
      : m.kind === 'arrow' ? `Arrow tip at ${pos} (tail x=${m.tail.x} y=${m.tail.y})`
      : `Pin at ${pos}`;
    lines.push(`${m.number}. ${label}: ${m.comment.trim() || '(no comment)'}`);
  }
  return lines.join('\n');
}

export function blocked(agent: AgentTarget) {
  return agent.blocked || agent.status === 'blocked';
}

export function selectable(agent: AgentTarget) {
  return agent.live && !blocked(agent) && agent.provider !== 'ollama' && agent.role !== 'orchestrator-parked';
}

export type Owner = NonNullable<ReturnType<PluginHost['session']>>;

export function active(host: PluginHost, owner: Owner) {
  const current = host.session();
  return current?.id === owner.id && current.domain === owner.domain;
}

export async function deliver(host: PluginHost, owner: Owner, target: AgentTarget, file: File,
  message: string, skillSlug?: string, originalId?: string, mounted = () => true) {
  function check() {
    if (!mounted() || !active(host, owner)) throw new Error('Active session changed.');
    const agent = host.agents().find(a => a.herdrId === target.herdrId);
    if (!agent || !selectable(agent) || agent.provider !== target.provider)
      throw new Error('Target is no longer available.');
    if (skillSlug && !host.skills().some(s => s.slug === skillSlug))
      throw new Error('Skill is no longer available.');
  }
  check();
  const attachment = await host.uploadAttachment(file);
  if (!attachment?.id) throw new Error('Image upload failed.');
  check();
  await host.sendToAgent(target.herdrId, {
    message, attachments: [attachment], ...(skillSlug ? { skillSlug } : {}),
  });
  if (originalId && originalId !== attachment.id && active(host, owner)) {
    try {
      await host.deleteAttachment(originalId);
    } catch {
      host.notify('Sent, but the original attachment could not be deleted.', 'warning');
      return false;
    }
  }
  return true;
}

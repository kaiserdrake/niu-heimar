import { useState } from 'react';
import { Plus } from 'lucide-react';
import { errorMessage, hubFetch } from '../api';
import { useConfirm } from '../lib/useConfirm';
import { getAccentTextColor, type ThemeTokens } from '../theme';
import type { McpRegistry, McpServerConfig } from '../types';

export interface McpAddFormProps {
  onAdded: (servers: McpServerConfig[]) => void;
  t: ThemeTokens;
}

/** Collapsible "add a custom MCP server" form shown at the bottom of the MCP popover. */
export function McpAddForm({ onAdded, t }: McpAddFormProps) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [transport, setTransport] = useState<'stdio' | 'http'>('stdio');
  const [url, setUrl] = useState('');
  const [args, setArgs] = useState('');
  const [command, setCommand] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { ask: askConfirm, dialog: confirmDialog } = useConfirm(t);

  const ready = name.trim() && (transport === 'http' ? url : command).trim();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    if (
      transport === 'stdio' &&
      !(await askConfirm({
        title: 'Trust stdio MCP command?',
        detail: 'This command can run as the hub user. Only add it if you trust it.',
        confirmLabel: 'Add server',
        danger: true,
      }))
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await hubFetch<McpRegistry>('/api/mcps', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          transport,
          ...(transport === 'http' ? { url: url.trim() } : {
            command: command.trim(), args: args.split(/\r?\n/).filter(arg => arg.trim() !== ''),
          }),
          description: 'Custom MCP server',
        }),
      });
      onAdded(res.connections);
      setUrl('');
      setArgs('');
      setName('');
      setCommand('');
      setOpen(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const inputStyle = { backgroundColor: t.bgMain, border: `1px solid ${t.border}`, color: t.textPrimary };

  return (
    <div className="px-3 py-2 space-y-2" style={{ borderTop: `1px solid ${t.borderSubtle}` }}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="text-[11px] font-medium inline-flex items-center gap-1 hover:underline"
        style={{ color: t.cyan }}
      >
        <Plus className="w-3 h-3" />
        Add MCP server
      </button>
      {open && (
        <form onSubmit={(e) => void submit(e)} className="space-y-1.5 text-[11px]">
          <input
            autoFocus
            aria-label="MCP server name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="mcp name"
            className="w-full rounded-lg px-2.5 py-1.5 niu-composer-textarea"
            style={inputStyle}
          />
          <select aria-label="MCP transport" value={transport} style={inputStyle}
            className="w-full rounded-lg px-2.5 py-1.5"
            onChange={e => setTransport(e.target.value === 'http' ? 'http' : 'stdio')}>
            <option value="stdio">stdio</option>
            <option value="http">HTTP</option>
          </select>
          {transport === 'http' ? (
            <input type="url" aria-label="MCP URL" value={url} placeholder="https://example.com/mcp"
              onChange={e => setUrl(e.target.value)} style={inputStyle}
              className="w-full rounded-lg px-2.5 py-1.5 niu-composer-textarea" />
          ) : (
            <>
              <input aria-label="MCP command" value={command} placeholder="Executable (e.g. npx)"
                onChange={e => setCommand(e.target.value)} style={inputStyle}
                className="w-full rounded-lg px-2.5 py-1.5 niu-composer-textarea" />
              <textarea aria-label="MCP arguments" value={args} placeholder="Arguments, one per line"
                onChange={e => setArgs(e.target.value)} style={inputStyle}
                className="w-full rounded-lg px-2.5 py-1.5 niu-composer-textarea" />
            </>
          )}
          {error && (
            <div role="alert" className="break-words" style={{ color: t.red }}>
              {error}
            </div>
          )}
          <button
            type="submit"
            disabled={busy || !ready}
            className="px-3 py-1 rounded-lg font-semibold disabled:opacity-50"
            style={{ backgroundColor: t.blue, color: getAccentTextColor(t) }}
          >
            {busy ? 'Adding...' : 'Add'}
          </button>
        </form>
      )}
      {confirmDialog}
    </div>
  );
}

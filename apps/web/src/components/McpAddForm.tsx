import { useState } from 'react';
import { Plus } from 'lucide-react';
import { errorMessage, hubFetch } from '../api';
import type { ThemeTokens } from '../theme';
import type { McpServerConfig } from '../types';

export interface McpAddFormProps {
  onAdded: (servers: McpServerConfig[]) => void;
  t: ThemeTokens;
}

/** Collapsible "add a custom MCP server" form shown at the bottom of the MCP popover. */
export function McpAddForm({ onAdded, t }: McpAddFormProps) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !command.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await hubFetch<{ servers: McpServerConfig[] }>('/api/mcps', {
        method: 'POST',
        body: JSON.stringify({
          id: `mcp-${Date.now().toString().slice(-4)}`,
          name: name.trim(),
          transport: /^https?:\/\//i.test(command.trim()) ? 'http' : 'stdio',
          scope: 'user',
          command: command.trim(),
          workAllowed: false,
          enabled: true,
          description: 'Custom MCP server',
        }),
      });
      onAdded(res.servers);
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
            className="w-full rounded-lg px-2.5 py-1.5 outline-none niu-composer-textarea"
            style={inputStyle}
          />
          <input
            aria-label="MCP command or URL"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            placeholder="npx -y ... or https://..."
            className="w-full rounded-lg px-2.5 py-1.5 outline-none niu-composer-textarea"
            style={inputStyle}
          />
          {error && (
            <div role="alert" className="break-words" style={{ color: t.red }}>
              {error}
            </div>
          )}
          <button
            type="submit"
            disabled={busy || !name.trim() || !command.trim()}
            className="px-3 py-1 rounded-lg font-semibold disabled:opacity-50"
            style={{ backgroundColor: t.blue, color: '#fff' }}
          >
            {busy ? 'Adding...' : 'Add'}
          </button>
        </form>
      )}
    </div>
  );
}

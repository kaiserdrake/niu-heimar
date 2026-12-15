import { Component, type ReactNode } from 'react';

export async function guardPlugin(run: () => void | Promise<void>, failed: () => void) {
  try { await run(); } catch { failed(); }
}

type Props = { name: string; disable(): void; children: ReactNode };

export function PluginFailure({ name, disable, reload }: Omit<Props, 'children'> & { reload(): void }) {
  return <div role="alertdialog" className="fixed inset-0 z-[9999] flex items-center justify-center gap-3 bg-black/80 text-white">
    {name} failed — <button onClick={reload}>Reload</button> / <button onClick={disable}>Disable</button>
  </div>;
}

export class PluginBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed
      ? <PluginFailure name={this.props.name} disable={this.props.disable} reload={() => this.setState({ failed: false })} />
      : this.props.children;
  }
}

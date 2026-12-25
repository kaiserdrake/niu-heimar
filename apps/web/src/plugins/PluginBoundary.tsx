import { Component, type ReactNode } from 'react';

export async function guardPlugin(run: () => void | Promise<void>, failed: (error: unknown) => void) {
  try { await run(); } catch (error) {
    console.error('Plugin failed', error);
    failed(error);
  }
}

/** A tab opened before a rebuild asks for code files that no longer exist. Only a page reload fetches the new ones. */
export const isStaleBuild = (error: unknown) =>
  /dynamically imported module|importing a module script failed|not a valid javascript mime type/i.test(String(error));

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

import { useEffect } from 'react';
import { ProvidersManager, type ProvidersManagerProps } from '../components/ProvidersManager';

export type ProvidersViewProps = Omit<ProvidersManagerProps, 'mode'>;

export function ProvidersView(props: ProvidersViewProps) {
  const { providers, onRecheckAll, t } = props;

  useEffect(() => {
    if (!providers.some((p) => p.status)) void onRecheckAll();
  }, []);

  return (
    <div className="flex-1 overflow-y-auto p-6" style={{ backgroundColor: t.bgMain }}>
      <div className="max-w-5xl space-y-4">
        <div>
          <h2 className="text-lg font-semibold" style={{ color: t.textPrimary }}>
            Providers
          </h2>
          <p className="text-xs mt-1" style={{ color: t.textSecondary }}>
            Enable or register AI providers, verify CLI &amp; auth status, and fetch available models or agents on demand.
          </p>
        </div>
        <ProvidersManager mode="settings" {...props} />
      </div>
    </div>
  );
}

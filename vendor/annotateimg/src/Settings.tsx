import type { PluginContext } from '@9hub/plugin-sdk';
import { preferences, presets } from './presets';

export default function Settings({ host }: PluginContext) {
  const defaults = preferences(host);
  return <div style={{ display:'flex', flexWrap:'wrap', gap:16 }}>
    <label>Default colour <input type="color" defaultValue={defaults.colour}
      onChange={e => host.storage.set('colour', e.target.value)}/></label>
    <label>Default instruction <select defaultValue={defaults.preset}
      style={{ background:host.theme.tokens.bgMain, color:host.theme.tokens.textPrimary }}
      onChange={e => host.storage.set('preset', e.target.value)}>
      <option value="">None</option>
      {presets.map(p => <option key={p}>{p}</option>)}
    </select></label>
    <label><input type="checkbox" defaultChecked={defaults.remember}
      onChange={e => host.storage.set('remember', e.target.checked)}/> Remember keep-open choice</label>
  </div>;
}

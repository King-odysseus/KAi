import { buildChoice, BUILD_MODES, type AppSettings, type BuildMode, type ModelChoice, type RoleTarget } from '@kai/contracts';
import type { ReactNode } from 'react';
import { MODE_NAMES } from './BuildWithMeSteps';
import { cloudKey, type CloudChoice } from './build-with-me';
import { OptionMenu } from './ui/OptionMenu';

export function describeModelChoice(value: ModelChoice, settings: AppSettings, choices: CloudChoice[]): string {
  const selected = choices.find((choice) => cloudKey(value.cloud) === choice.key);
  const cloudName = selected?.label ?? targetName(value.cloud);
  if (value.mode === 'own') return 'Gateway builds';
  if (value.mode === 'own-with-cloud') return cloudName ? `Gateway builds, ${cloudName} helps` : 'Gateway builds, cloud helps';
  return cloudName ? `${cloudName} builds` : 'Cloud builds';
}

function targetName(target: RoleTarget | null): string {
  if (!target) return '';
  if (target.execution === 'cli') return target.agent ?? '';
  return target.api?.model ?? target.api?.provider ?? '';
}

export function ModelChoiceMenu({ value, settings, choices, disabled, onChange }: {
  value: ModelChoice;
  settings: AppSettings;
  choices: CloudChoice[];
  disabled?: boolean;
  onChange: (value: ModelChoice) => void;
}): ReactNode {
  const result = buildChoice(value.mode, { settings, cloud: value.cloud });
  const unavailable = 'unavailable' in result ? result.unavailable : null;
  const selectMode = (mode: BuildMode): void => onChange({ ...value, mode });
  const selectCloud = (key: string): void => {
    const target = choices.find((choice) => choice.key === key)?.target ?? null;
    onChange({ ...value, cloud: target });
  };
  return <div className="bwm-row">
    <OptionMenu ariaLabel="Who does the work" value={value.mode} disabled={disabled} onChange={selectMode} options={BUILD_MODES.map((mode) => ({ value: mode, label: MODE_NAMES[mode].name }))} />
    {value.mode !== 'own' && <OptionMenu ariaLabel="Cloud model" value={cloudKey(value.cloud)} disabled={disabled} onChange={selectCloud} options={choices.map(({ key, label }) => ({ value: key, label }))} />}
    {unavailable && <small role="status">{unavailable}</small>}
  </div>;
}

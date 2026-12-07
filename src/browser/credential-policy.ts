import type { AppConfig } from '../config';
import type { BrowserObservation } from './playwright-cli';

export type CredentialConfigKey = 'DEMO_USERNAME' | 'DEMO_PASSWORD';

const EXPECTED_FIELD_NAME: Record<CredentialConfigKey, string> = {
  DEMO_USERNAME: 'Username',
  DEMO_PASSWORD: 'Password',
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function assertCredentialFillAllowed(
  configKey: CredentialConfigKey,
  targetRef: string,
  observation: BrowserObservation,
  config: AppConfig,
  usedCredentialKeys: ReadonlySet<CredentialConfigKey>,
): void {
  const expectedUrl = new URL(config.demoBaseUrl);
  const observedUrl = new URL(observation.currentUrl, expectedUrl);
  if (observedUrl.origin !== expectedUrl.origin || observedUrl.pathname !== expectedUrl.pathname) {
    throw new Error(`${configKey} may only be filled on the configured login page.`);
  }
  if (usedCredentialKeys.has(configKey)) {
    throw new Error(`${configKey} has already been filled during this run.`);
  }

  const targetLine = observation.snapshot
    .split(/\r?\n/)
    .find((line) => line.includes(`[ref=${targetRef}]`));
  const expectedName = EXPECTED_FIELD_NAME[configKey];
  const fieldPattern = new RegExp(`\\btextbox\\s+"${escapeRegExp(expectedName)}"(?:\\s|:|$)`, 'i');
  if (!targetLine || !fieldPattern.test(targetLine)) {
    throw new Error(`${configKey} may only be filled into the accessible ${expectedName} textbox.`);
  }
}

import 'dotenv/config';
import { resolve } from 'node:path';

export interface AppConfig {
  openaiApiKey?: string;
  primaryModel: string;
  fallbackModel: string;
  planningEffort: 'low' | 'medium' | 'high';
  actionEffort: 'low' | 'medium' | 'high';
  githubToken?: string;
  rfqaLabel: string;
  demoBaseUrl: string;
  demoUsername?: string;
  demoPassword?: string;
  headless: boolean;
  maxActionsPerCriterion: number;
  maxActionsPerRun: number;
  assertionTimeoutMs: number;
  assertionPollMs: number;
  browserCommandTimeoutMs: number;
  modelRequestTimeoutMs: number;
  runTimeoutMs: number;
  evidenceRoot: string;
}

function positiveInteger(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return value;
}

function effort(name: string, fallback: 'low' | 'medium' | 'high') {
  const value = process.env[name] ?? fallback;
  if (!['low', 'medium', 'high'].includes(value)) {
    throw new Error(`${name} must be low, medium, or high.`);
  }
  return value as 'low' | 'medium' | 'high';
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const config: AppConfig = {
    openaiApiKey: process.env.OPENAI_API_KEY,
    primaryModel: process.env.OPENAI_MODEL ?? 'gpt-6-luna',
    fallbackModel: process.env.OPENAI_FALLBACK_MODEL ?? 'gpt-6.1-terra',
    planningEffort: effort('OPENAI_PLANNING_EFFORT', 'medium'),
    actionEffort: effort('OPENAI_ACTION_EFFORT', 'low'),
    githubToken: process.env.GITHUB_TOKEN,
    rfqaLabel: (process.env.RFQA_LABEL ?? 'status:ready-for-qa').toLowerCase(),
    demoBaseUrl: process.env.DEMO_BASE_URL ?? 'https://www.saucedemo.com/',
    demoUsername: process.env.DEMO_USERNAME,
    demoPassword: process.env.DEMO_PASSWORD,
    headless: (process.env.HEADLESS ?? 'true').toLowerCase() !== 'false',
    maxActionsPerCriterion: positiveInteger('MAX_ACTIONS_PER_CRITERION', 10),
    maxActionsPerRun: positiveInteger('MAX_ACTIONS_PER_RUN', 30),
    assertionTimeoutMs: positiveInteger('ASSERTION_TIMEOUT_MS', 4_000),
    assertionPollMs: positiveInteger('ASSERTION_POLL_MS', 250),
    browserCommandTimeoutMs: positiveInteger('BROWSER_COMMAND_TIMEOUT_MS', 15_000),
    modelRequestTimeoutMs: positiveInteger('MODEL_REQUEST_TIMEOUT_MS', 45_000),
    runTimeoutMs: positiveInteger('RUN_TIMEOUT_MS', 240_000),
    evidenceRoot: resolve(process.env.EVIDENCE_ROOT ?? 'evidence/runs'),
  };

  Object.assign(config, overrides);
  const url = new URL(config.demoBaseUrl);
  if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
    throw new Error('DEMO_BASE_URL must use HTTPS unless it targets localhost.');
  }
  return config;
}

export function redactSecrets(text: string, config: AppConfig): string {
  let redacted = text;
  for (const secret of [config.openaiApiKey, config.githubToken, config.demoUsername, config.demoPassword]) {
    if (secret) redacted = redacted.split(secret).join('[REDACTED]');
  }
  return redacted;
}

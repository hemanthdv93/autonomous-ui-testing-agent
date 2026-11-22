import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { AppConfig } from '../config';
import { redactSecrets } from '../config';
import type { CriterionResult, NormalizedIssue, RunStatus, TestPlan, TokenUsageRecord } from '../domain/schemas';

export interface RunReport {
  runId: string;
  status: RunStatus;
  startedAt: string;
  finishedAt: string;
  source: 'github' | 'fixture';
  issueTitle: string;
  issueUrl?: string;
  rfqaLabel: string;
  primaryModel: string;
  fallbackModel: string;
  fallbackUsed: boolean;
  fallbackReasons: string[];
  tokenUsage: TokenUsageRecord[];
  estimatedCostUsd: number;
  criteria: CriterionResult[];
  blocker?: string;
  traceEvidence: string[];
}

function safeTimestamp(date = new Date()): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

function markdownReport(report: RunReport): string {
  const lines = [
    '# Autonomous QA Agent Run',
    '',
    `- Run ID: ${report.runId}`,
    `- Status: **${report.status}**`,
    `- Source: ${report.source}`,
    `- Issue: ${report.issueTitle}`,
    `- Primary model: ${report.primaryModel}`,
    `- Fallback model: ${report.fallbackModel}`,
    `- Fallback used: ${report.fallbackUsed}`,
    `- Estimated model cost: $${report.estimatedCostUsd.toFixed(6)}`,
    '',
  ];
  if (report.blocker) lines.push(`## Blocker\n\n${report.blocker}\n`);
  lines.push('## Criteria', '');
  if (report.criteria.length === 0) lines.push('No acceptance criteria were executed.', '');
  for (const result of report.criteria) {
    lines.push(
      `### ${result.criterionId}: ${result.status}`,
      '',
      `- Reason: ${result.reason}`,
      `- Last action: ${result.lastAction ?? 'None'}`,
      `- Expected: ${result.expected.join('; ') || 'Not evaluated'}`,
      `- Observed: ${result.observed.join('; ') || 'Not evaluated'}`,
      `- Evidence: ${result.evidence.join(', ') || 'None'}`,
      '',
    );
  }
  if (report.fallbackReasons.length > 0) {
    lines.push('## Fallback reasons', '', ...report.fallbackReasons.map((reason) => `- ${reason}`), '');
  }
  return `${lines.join('\n')}\n`;
}

export class EvidenceWriter {
  readonly runId: string;
  readonly runDirectory: string;
  readonly screenshotsDirectory: string;
  readonly observationsDirectory: string;
  readonly traceDirectory: string;
  readonly startedAt = new Date().toISOString();
  private readonly actionsPath: string;

  private constructor(
    private readonly config: AppConfig,
    runId: string,
    runDirectory: string,
  ) {
    this.runId = runId;
    this.runDirectory = runDirectory;
    this.screenshotsDirectory = join(runDirectory, 'screenshots');
    this.observationsDirectory = join(runDirectory, 'observations');
    this.traceDirectory = join(runDirectory, 'trace');
    this.actionsPath = join(runDirectory, 'actions.jsonl');
  }

  static async create(config: AppConfig, issue: NormalizedIssue): Promise<EvidenceWriter> {
    const suffix = issue.source === 'github' && issue.number ? `github-${issue.number}` : issue.source;
    const runId = `${safeTimestamp()}-${suffix}`;
    const runDirectory = join(config.evidenceRoot, runId);
    const writer = new EvidenceWriter(config, runId, runDirectory);
    await Promise.all([
      mkdir(writer.screenshotsDirectory, { recursive: true }),
      mkdir(writer.observationsDirectory, { recursive: true }),
      mkdir(writer.traceDirectory, { recursive: true }),
    ]);
    await writer.writeJson('issue.json', issue);
    return writer;
  }

  projectRelative(path: string): string {
    return relative(process.cwd(), path).replace(/\\/g, '/');
  }

  async writeJson(filename: string, value: unknown): Promise<string> {
    const path = join(this.runDirectory, filename);
    const serialized = redactSecrets(JSON.stringify(value, null, 2), this.config);
    await writeFile(path, `${serialized}\n`, 'utf8');
    return this.projectRelative(path);
  }

  async writePlan(plan: TestPlan): Promise<string> {
    return this.writeJson('plan.json', plan);
  }

  async writeObservation(criterionId: string, sequence: number, snapshot: string): Promise<string> {
    const filename = `${criterionId}-${String(sequence).padStart(3, '0')}.yml`;
    const path = join(this.observationsDirectory, filename);
    await writeFile(path, redactSecrets(snapshot, this.config), 'utf8');
    return this.projectRelative(path);
  }

  screenshotPath(criterionId: string, sequence: number): string {
    return join(this.screenshotsDirectory, `${criterionId}-${String(sequence).padStart(3, '0')}.png`);
  }

  async log(criterionId: string | undefined, message: string, details: Record<string, unknown> = {}): Promise<void> {
    const entry = {
      timestamp: new Date().toISOString(),
      criterionId,
      message: redactSecrets(message, this.config),
      details,
    };
    await appendFile(this.actionsPath, `${redactSecrets(JSON.stringify(entry), this.config)}\n`, 'utf8');
  }

  async finalize(report: Omit<RunReport, 'runId' | 'startedAt' | 'finishedAt'>): Promise<{ json: string; markdown: string }> {
    const complete: RunReport = {
      ...report,
      runId: this.runId,
      startedAt: this.startedAt,
      finishedAt: new Date().toISOString(),
    };
    const json = await this.writeJson('report.json', complete);
    const markdownPath = join(this.runDirectory, 'report.md');
    await writeFile(markdownPath, markdownReport(complete), 'utf8');
    return { json, markdown: this.projectRelative(markdownPath) };
  }
}

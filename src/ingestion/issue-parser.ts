import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { normalizedIssueSchema, type Criterion, type NormalizedIssue } from '../domain/schemas';

const externalIssueSchema = z.object({
  number: z.number().int().positive().optional(),
  title: z.string().min(1),
  body: z.string().nullable().transform((value) => value ?? ''),
  state: z.string().min(1),
  labels: z.array(z.union([z.string(), z.object({ name: z.string() })])),
  html_url: z.string().optional(),
  pull_request: z.unknown().optional(),
});

export function parseCriteria(body: string): Criterion[] {
  const criteria: Criterion[] = [];
  const seen = new Set<string>();
  for (const line of body.split(/\r?\n/)) {
    const match = line.trim().match(/^(AC-\d+)\s*[.:)-]\s*(.+)$/i);
    if (!match) continue;
    const id = match[1].toUpperCase();
    if (seen.has(id)) throw new Error(`Duplicate acceptance-criterion ID: ${id}`);
    seen.add(id);
    criteria.push({ id, text: match[2].trim() });
  }
  if (criteria.length === 0) {
    throw new Error('No acceptance criteria were found. Use lines such as "AC-1. Expected behavior".');
  }
  return criteria;
}

export function normalizeExternalIssue(raw: unknown, source: 'github' | 'fixture'): NormalizedIssue {
  const issue = externalIssueSchema.parse(raw);
  if (issue.pull_request) throw new Error('Pull requests are not accepted as QA issues.');
  if (!issue.body.trim()) throw new Error('The issue body is empty.');
  const applicationMatch = issue.body.match(/^Application:\s*([a-z0-9_-]+)\s*$/im);
  if (!applicationMatch) throw new Error('The issue must contain an "Application: <key>" line.');
  return normalizedIssueSchema.parse({
    source,
    number: issue.number,
    title: issue.title,
    body: issue.body,
    state: issue.state,
    labels: issue.labels.map((label) => typeof label === 'string' ? label : label.name),
    htmlUrl: issue.html_url,
    application: applicationMatch[1].toLowerCase(),
    criteria: parseCriteria(issue.body),
  });
}

export async function loadFixture(path: string): Promise<NormalizedIssue> {
  const contents = await readFile(path, 'utf8');
  return normalizeExternalIssue(JSON.parse(contents), 'fixture');
}

export function isReadyForQa(issue: NormalizedIssue, label: string): boolean {
  return issue.state.toLowerCase() === 'open'
    && issue.labels.some((candidate) => candidate.toLowerCase() === label.toLowerCase());
}

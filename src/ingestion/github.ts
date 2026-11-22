import { normalizeExternalIssue } from './issue-parser';
import type { NormalizedIssue } from '../domain/schemas';

interface GitHubReference {
  owner: string;
  repo: string;
  issueNumber: number;
}

export function parseGitHubReference(value: string): GitHubReference {
  const urlMatch = value.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)\/issues\/(\d+)\/?$/i);
  const shortMatch = value.match(/^([^/\s]+)\/([^#\s]+)#(\d+)$/);
  const match = urlMatch ?? shortMatch;
  if (!match) {
    throw new Error('Issue reference must be a GitHub issue URL or OWNER/REPO#NUMBER.');
  }
  return { owner: match[1], repo: match[2], issueNumber: Number(match[3]) };
}

export async function fetchGitHubIssue(reference: string, token?: string): Promise<NormalizedIssue> {
  const { owner, repo, issueNumber } = parseGitHubReference(reference);
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'bounded-autonomous-qa-agent',
    'X-GitHub-Api-Version': '2026-03-10',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}`,
    { headers, signal: AbortSignal.timeout(15_000) },
  );
  if (!response.ok) {
    throw new Error(`GitHub issue fetch failed with HTTP ${response.status}.`);
  }
  return normalizeExternalIssue(await response.json(), 'github');
}

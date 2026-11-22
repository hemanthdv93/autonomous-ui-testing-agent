import { resolve } from 'node:path';
import { loadConfig } from './config';
import { executeRun } from './agent/runner';
import { fetchGitHubIssue } from './ingestion/github';
import { loadFixture } from './ingestion/issue-parser';

interface CliArguments {
  fixture?: string;
  issue?: string;
  dryRun: boolean;
  headed: boolean;
}

function usage(): string {
  return `
Autonomous QA agent

Usage:
  npm.cmd run agent:fixture
  npm.cmd run agent -- --issue OWNER/REPO#123
  npm.cmd run agent -- --issue https://github.com/OWNER/REPO/issues/123
  npm.cmd run agent:preflight

Options:
  --fixture <path>  Read a checked-in GitHub-shaped fixture.
  --issue <ref>     Fetch a live GitHub issue.
  --dry-run         Stop after ingestion and RFQA validation.
  --headed          Show the browser during execution.
`.trim();
}

function parseArguments(argv: string[]): CliArguments {
  const result: CliArguments = { dryRun: false, headed: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--fixture') {
      result.fixture = argv[++index];
    } else if (argument === '--issue') {
      result.issue = argv[++index];
    } else if (argument === '--dry-run') {
      result.dryRun = true;
    } else if (argument === '--headed') {
      result.headed = true;
    } else if (argument === '--help' || argument === '-h') {
      console.log(usage());
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }
  if ((result.fixture ? 1 : 0) + (result.issue ? 1 : 0) !== 1) {
    throw new Error('Provide exactly one of --fixture or --issue.');
  }
  return result;
}

async function main(): Promise<void> {
  const args = parseArguments(process.argv.slice(2));
  const config = loadConfig(args.headed ? { headless: false } : {});
  const issue = args.fixture
    ? await loadFixture(resolve(args.fixture))
    : await fetchGitHubIssue(args.issue!, config.githubToken);
  const outcome = await executeRun(issue, config, { dryRun: args.dryRun });
  console.log(JSON.stringify(outcome, null, 2));
  process.exitCode = outcome.status === 'FAIL' ? 1 : outcome.status === 'BLOCKED' ? 2 : 0;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  console.error(usage());
  process.exitCode = 2;
});

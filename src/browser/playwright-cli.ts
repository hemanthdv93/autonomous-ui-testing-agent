import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { cp, mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import type { AppConfig } from '../config';
import { redactSecrets } from '../config';

export interface BrowserObservation {
  currentUrl: string;
  snapshot: string;
  refs: Set<string>;
  hash: string;
}

interface CommandResult {
  stdout: string;
  stderr: string;
}

function extractMarkdownPath(output: string, label: string): string | undefined {
  const match = output.match(new RegExp(`\\[${label.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}\\]\\(([^)]+)\\)`));
  return match?.[1];
}

export class PlaywrightCliBrowser {
  private readonly cliPath: string;
  private lastObservation?: BrowserObservation;

  constructor(
    private readonly config: AppConfig,
    readonly sessionName: string,
    private readonly cwd = process.cwd(),
  ) {
    const require = createRequire(import.meta.url);
    const packagePath = require.resolve('playwright/package.json');
    this.cliPath = join(dirname(packagePath), 'cli.js');
  }

  async open(): Promise<void> {
    this.assertAllowedUrl(this.config.demoBaseUrl);
    const args = ['open', this.config.demoBaseUrl, '--browser', 'chrome'];
    if (!this.config.headless) args.push('--headed');
    await this.run(args);
  }

  async startTracing(): Promise<void> {
    await this.run(['tracing-start']);
  }

  async stopTracing(destinationDirectory: string): Promise<string[]> {
    const result = await this.run(['tracing-stop']);
    await mkdir(destinationDirectory, { recursive: true });
    const copied: string[] = [];
    const candidates = [
      ['Trace', 'trace.trace'],
      ['Network log', 'trace.network'],
      ['Resources', 'resources'],
    ] as const;
    for (const [label, filename] of candidates) {
      const reported = extractMarkdownPath(result.stdout, label);
      if (!reported) continue;
      const source = isAbsolute(reported) ? reported : resolve(this.cwd, reported);
      const target = join(destinationDirectory, filename);
      try {
        await cp(source, target, { recursive: true });
        copied.push(target);
      } catch {
        // A trace may omit network/resources; the caller records what was copied.
      }
    }
    return copied;
  }

  async snapshot(): Promise<BrowserObservation> {
    const result = await this.run(['snapshot']);
    const snapshotPath = extractMarkdownPath(result.stdout, 'Snapshot');
    let snapshot = result.stdout;
    if (snapshotPath) {
      const resolvedPath = isAbsolute(snapshotPath) ? snapshotPath : resolve(this.cwd, snapshotPath);
      snapshot = await readFile(resolvedPath, 'utf8');
    }
    snapshot = redactSecrets(snapshot, this.config);
    const currentUrl = result.stdout.match(/- Page URL:\s*(\S+)/)?.[1] ?? this.lastObservation?.currentUrl ?? this.config.demoBaseUrl;
    this.assertAllowedUrl(currentUrl);
    const refs = new Set([...snapshot.matchAll(/\[ref=(e\d+)\]/g)].map((match) => match[1]));
    const hash = createHash('sha256').update(`${currentUrl}\n${snapshot}`).digest('hex');
    this.lastObservation = { currentUrl, snapshot, refs, hash };
    return this.lastObservation;
  }

  assertFreshRef(ref: string, observation: BrowserObservation): void {
    if (this.lastObservation?.hash !== observation.hash) {
      throw new Error('The supplied browser observation is stale.');
    }
    if (!observation.refs.has(ref)) {
      throw new Error(`Element ref ${ref} is not present in the latest accessibility snapshot.`);
    }
  }

  async click(ref: string, observation: BrowserObservation): Promise<void> {
    this.assertFreshRef(ref, observation);
    await this.run(['click', ref]);
    this.lastObservation = undefined;
  }

  async fill(ref: string, value: string, observation: BrowserObservation): Promise<void> {
    this.assertFreshRef(ref, observation);
    await this.run(['fill', ref, value]);
    this.lastObservation = undefined;
  }

  async press(key: string): Promise<void> {
    await this.run(['press', key]);
    this.lastObservation = undefined;
  }

  async goBack(): Promise<void> {
    await this.run(['go-back']);
    this.lastObservation = undefined;
  }

  async screenshot(filename: string): Promise<void> {
    await mkdir(dirname(filename), { recursive: true });
    await this.run(['screenshot', '--filename', filename, '--full-page']);
  }

  async close(): Promise<void> {
    try {
      await this.run(['close']);
    } catch {
      // Cleanup is best effort; the primary error remains the actionable result.
    }
  }

  private assertAllowedUrl(value: string): void {
    const expected = new URL(this.config.demoBaseUrl);
    const actual = new URL(value, expected);
    if (actual.origin !== expected.origin) {
      throw new Error(`Navigation outside the configured origin is blocked: ${actual.origin}`);
    }
  }

  private run(commandArgs: string[]): Promise<CommandResult> {
    const args = [this.cliPath, 'cli', `-s=${this.sessionName}`, ...commandArgs];
    return new Promise((resolvePromise, reject) => {
      const child = spawn(process.execPath, args, {
        cwd: this.cwd,
        env: process.env,
        shell: false,
        windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      const timeout = setTimeout(() => {
        child.kill();
        reject(new Error(`Playwright CLI command timed out after ${this.config.browserCommandTimeoutMs} ms.`));
      }, this.config.browserCommandTimeoutMs);
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => { stdout += chunk; });
      child.stderr.on('data', (chunk: string) => { stderr += chunk; });
      child.on('error', (error) => {
        clearTimeout(timeout);
        reject(new Error(`Playwright CLI could not start: ${error.message}`));
      });
      child.on('close', (code) => {
        clearTimeout(timeout);
        if (code !== 0) {
          const safeError = redactSecrets(stderr || stdout, this.config).trim();
          reject(new Error(`Playwright CLI command failed with exit code ${code}: ${safeError}`));
          return;
        }
        resolvePromise({
          stdout: redactSecrets(stdout, this.config),
          stderr: redactSecrets(stderr, this.config),
        });
      });
    });
  }
}

// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/* eslint-disable @typescript-eslint/no-explicit-any */
import * as dns from 'node:dns';
import * as fs from 'node:fs';
import * as http from 'node:http';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vm from 'node:vm';
import { execFileSync } from 'node:child_process';

const HEADLESS_SHELL = 'chrome-headless-shell';
const PATH_BROWSERS = ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable'];

/** A browser to connect to over the DevTools protocol (the CI job's Chrome service container), or one to launch. */
export type BrowserTarget =
  | { readonly kind: 'remote'; readonly url: string }
  | { readonly kind: 'local'; readonly executable: string };

function executable(file: string | null | undefined): string | null {
  if (!file) return null;
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

/** The chrome-headless-shell build id the installed puppeteer-core declares, or null with the reason. */
export function declaredHeadlessShellBuild(): { build: string | null; why: string } {
  let root: string;
  try {
    root = path.dirname(require.resolve('puppeteer-core/package.json'));
  } catch {
    return { build: null, why: 'puppeteer-core is not installed (run yarn install)' };
  }
  for (const rel of [
    'lib/cjs/puppeteer/revisions.js',
    'lib/esm/puppeteer/revisions.js',
    'lib/puppeteer/revisions.js',
  ]) {
    try {
      const text = fs.readFileSync(path.join(root, rel), 'utf8');
      const match = /['"]chrome-headless-shell['"]\s*:\s*['"]([^'"]+)['"]/.exec(text);
      if (match) return { build: match[1], why: '' };
    } catch {
      // try the next layout
    }
  }
  return {
    build: null,
    why: "puppeteer-core's revisions file does not declare chrome-headless-shell (its layout changed; update declaredHeadlessShellBuild)",
  };
}

export function puppeteerCacheDir(): string {
  return process.env.PUPPETEER_CACHE_DIR || path.join(os.homedir(), '.cache', 'puppeteer');
}

/** Where puppeteer's cache holds the declared headless shell, or null with the reason. */
export function cachedHeadlessShell(): { path: string | null; why: string } {
  const { build, why } = declaredHeadlessShellBuild();
  if (!build) return { path: null, why };
  const cache = puppeteerCacheDir();
  let candidate: string | null = null;
  let resolverWhy = '';
  try {
    const browsers = createRequire(require.resolve('puppeteer-core/package.json'))(
      '@puppeteer/browsers',
    );
    candidate = browsers.computeExecutablePath({
      browser: HEADLESS_SHELL,
      buildId: build,
      cacheDir: cache,
    });
  } catch (error) {
    resolverWhy = `the @puppeteer/browsers resolver could not be asked (${(error as Error).message})`;
  }
  if (!candidate) {
    if (process.platform !== 'linux' || process.arch !== 'x64') {
      return {
        path: null,
        why: `${resolverWhy}, and the hand-built cache layout covers only Linux x86-64, not ${process.platform}/${process.arch}`,
      };
    }
    candidate = path.join(
      cache,
      HEADLESS_SHELL,
      `linux-${build}`,
      `${HEADLESS_SHELL}-linux64`,
      HEADLESS_SHELL,
    );
  }
  const found = executable(candidate);
  if (!found) {
    return {
      path: null,
      why: `${HEADLESS_SHELL} ${build} is absent from ${cache} (checked ${candidate}); run yarn workspace @cfq/widgets install-browser`,
    };
  }
  return { path: found, why: '' };
}

function onPath(name: string): string | null {
  try {
    return executable(execFileSync('which', [name], { encoding: 'utf8' }).trim());
  } catch {
    return null;
  }
}

/** The browser the arm connects to or launches, and every lookup's reason when none was found. */
export function findBrowser(): { target: BrowserTarget | null; reasons: string[] } {
  const reasons: string[] = [];
  // The CI job's Chrome service container (.gitlab-ci.yml, widgets-browser): a DevTools endpoint, nothing to launch.
  const remote = process.env.CFQ_BROWSER_URL;
  if (remote) {
    try {
      new URL(remote);
      return { target: { kind: 'remote', url: remote }, reasons };
    } catch {
      reasons.push(`CFQ_BROWSER_URL=${remote} is not a URL`);
    }
  } else {
    reasons.push('CFQ_BROWSER_URL is not set');
  }
  const explicit = process.env.PUPPETEER_EXECUTABLE_PATH;
  if (explicit) {
    const found = executable(explicit);
    if (found) {
      if (path.basename(found) !== HEADLESS_SHELL) {
        console.warn(
          `PUPPETEER_EXECUTABLE_PATH names ${path.basename(found)}, not ${HEADLESS_SHELL}; a branded browser may make its own network requests during the arm`,
        );
      }
      return { target: { kind: 'local', executable: found }, reasons };
    }
    reasons.push(`PUPPETEER_EXECUTABLE_PATH=${explicit} is not an executable file`);
  } else {
    reasons.push('PUPPETEER_EXECUTABLE_PATH is not set');
  }
  const cached = cachedHeadlessShell();
  if (cached.path) return { target: { kind: 'local', executable: cached.path }, reasons };
  reasons.push(cached.why);
  for (const name of PATH_BROWSERS) {
    const found = onPath(name);
    if (found) {
      console.warn(
        `using ${found} from PATH because no pinned ${HEADLESS_SHELL} was found: ${cached.why}`,
      );
      return { target: { kind: 'local', executable: found }, reasons };
    }
  }
  reasons.push(`none of ${PATH_BROWSERS.join(', ')} is on PATH`);
  return { target: null, reasons };
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

/**
 * The address the browser reaches the arm's server at, decided from the CHOSEN target, never from the environment: 127.0.0.1 for
 * a browser this process launches (a local target, including the case where CFQ_BROWSER_URL was set but malformed and
 * findBrowser fell through to a launch route, which therefore never binds 0.0.0.0); for a remote browser (the CI service
 * container) the job container's own first non-internal IPv4 address, because the service container cannot reach this
 * container's loopback. A local browser on a host with no non-internal IPv4 address is not an error. Throws only when a remote
 * target is chosen and no such address exists.
 */
export function serverHost(target: BrowserTarget): { listen: string; reach: string } {
  if (target.kind === 'local') return { listen: '127.0.0.1', reach: '127.0.0.1' };
  for (const addresses of Object.values(os.networkInterfaces())) {
    const own = (addresses ?? []).find((a) => a.family === 'IPv4' && !a.internal);
    if (own) return { listen: '0.0.0.0', reach: own.address };
  }
  throw new Error(
    `the remote browser ${target.url} was chosen but this host has no non-internal IPv4 address for it to reach the arm's server at`,
  );
}

/** Serve `dir` for the chosen browser (serverHost); `requests` collects every request line the server saw. */
export async function withServer<T>(
  dir: string,
  target: BrowserTarget,
  fn: (origin: string, requests: string[]) => Promise<T>,
): Promise<T> {
  const requests: string[] = [];
  const host = serverHost(target);
  const server = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    // Neither page declares an icon, so a branded Chrome asks for /favicon.ico on its own; an empty answer keeps that
    // browser-initiated request from showing up as a console error on the page.
    if (req.url === '/favicon.ico') {
      res.writeHead(204).end();
      return;
    }
    const file = path.join(
      dir,
      decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname),
    );
    if (
      !file.startsWith(dir + path.sep) ||
      !fs.existsSync(file) ||
      fs.statSync(file).isDirectory()
    ) {
      res.writeHead(404).end();
      return;
    }
    res
      .writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' })
      .end(fs.readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, host.listen, resolve));
  const address = server.address() as { port: number };
  try {
    return await fn(`http://${host.reach}:${address.port}`, requests);
  } finally {
    // A remote browser outlives the visit and keeps its connections to this server open, which would hold close() forever.
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

export interface Visit {
  readonly requests: string[];
  readonly pageErrors: string[];
  readonly consoleErrors: string[];
  readonly violations: { directive: string; blocked: string }[];
  readonly browserVersion: string;
  evaluate<T>(fn: () => T): Promise<T>;
  close(): Promise<void>;
}

/** Waits between the attempts to read /json/version: 7 retries, 9.75 s in all, so a service that is still starting is waited for and a dead one is reported. */
const VERSION_RETRY_DELAYS_MS = [250, 500, 1000, 2000, 2000, 2000, 2000];

/**
 * Connect to a remote browser's DevTools endpoint. Chrome's DevTools HTTP server refuses a Host header that is neither an IP
 * address nor localhost, so the service alias (CFQ_BROWSER_URL=http://chrome:9222) is resolved to its address first, and the
 * websocket URL /json/version returns is rewritten to that address for the same reason. The service's HEALTHCHECK_TCP_PORT
 * makes the runner wait for the port, and the port can open before the endpoint answers, so the lookup and the read are
 * retried with the bounded backoff above; the last failure is named when every attempt fails.
 */
async function connectRemote(puppeteer: any, url: string): Promise<any> {
  const endpoint = new URL(url);
  const port = endpoint.port || '9222';
  let lastError: unknown;
  let address = '';
  let version: { webSocketDebuggerUrl: string } | undefined;
  for (let attempt = 0; attempt <= VERSION_RETRY_DELAYS_MS.length && !version; attempt++) {
    try {
      address = (await dns.promises.lookup(endpoint.hostname, { family: 4 })).address;
      const response = await fetch(`http://${address}:${port}/json/version`);
      if (!response.ok) throw new Error(`${url}/json/version answered ${response.status}`);
      version = (await response.json()) as { webSocketDebuggerUrl: string };
    } catch (error) {
      lastError = error;
      if (attempt < VERSION_RETRY_DELAYS_MS.length) {
        await new Promise<void>((resolve) => setTimeout(resolve, VERSION_RETRY_DELAYS_MS[attempt]));
      }
    }
  }
  if (!version) {
    throw new Error(
      `${url}/json/version did not answer in ${VERSION_RETRY_DELAYS_MS.length + 1} attempts: ${(lastError as Error)?.message ?? String(lastError)}`,
    );
  }
  const ws = new URL(version.webSocketDebuggerUrl);
  ws.hostname = address;
  ws.port = port;
  return puppeteer.connect({ browserWSEndpoint: ws.toString() });
}

/**
 * puppeteer-core is ESM only, and jest's module system refuses to require it (and, without a flag, to import it). A script
 * compiled through node:vm with the main context's default loader imports it with Node's own loader, resolving from this file.
 */
async function loadPuppeteer(): Promise<any> {
  const script = new vm.Script("import('puppeteer-core')", {
    filename: __filename,
    importModuleDynamically: (vm as any).constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
  });
  const loaded = await script.runInThisContext();
  return loaded.default ?? loaded;
}

/**
 * Load `url` in a fresh page of a headless browser (launched, or connected to over the DevTools protocol), with a probe
 * installed before any page script runs that records securitypolicyviolation events, and wait for the load event plus
 * 500 ms of network quiet.
 */
export async function visit(target: BrowserTarget, url: string): Promise<Visit> {
  const puppeteer = await loadPuppeteer();
  let shortTmp: string | null = null;
  let browser: any;
  if (target.kind === 'remote') {
    browser = await connectRemote(puppeteer, target.url);
  } else {
    const args: string[] = [];
    // A root user (a CI container) cannot start the browser inside its own sandbox.
    if (typeof process.getuid === 'function' && process.getuid() === 0) args.push('--no-sandbox');
    // Chromium puts its singleton socket under TMPDIR and exits when that path exceeds the Unix
    // socket limit (108 bytes on Linux); a long private TMPDIR needs a short one for the browser.
    const env = { ...process.env };
    if ((os.tmpdir() + '/com.google.Chrome.XXXXXX/SingletonSocket').length > 100) {
      shortTmp = fs.mkdtempSync('/tmp/cfq-browser-');
      env.TMPDIR = shortTmp;
    }
    browser = await puppeteer.launch({
      executablePath: target.executable,
      headless: true,
      args,
      env,
    });
  }
  const page = await browser.newPage();
  const requests: string[] = [];
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('request', (request: any) => requests.push(request.url()));
  page.on('pageerror', (error: any) => pageErrors.push(String(error?.message ?? error)));
  page.on('console', (message: any) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  await page.evaluateOnNewDocument(() => {
    const violations: { directive: string; blocked: string }[] = [];
    document.addEventListener('securitypolicyviolation', (event: any) =>
      violations.push({ directive: event.violatedDirective, blocked: event.blockedURI }),
    );
    Object.defineProperty(window, '__cfqViolations', { value: violations });
  });
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForNetworkIdle({ idleTime: 500, timeout: 15000 });
  const violations = await page.evaluate(
    () => (window as any).__cfqViolations as { directive: string; blocked: string }[],
  );
  const browserVersion = await browser.version();
  return {
    requests,
    pageErrors,
    consoleErrors,
    violations,
    browserVersion,
    evaluate: (fn) => page.evaluate(fn),
    close: async () => {
      if (target.kind === 'remote') {
        // The service container's browser outlives every visit: close this visit's page and let go of the connection.
        await page.close();
        await browser.disconnect();
      } else {
        await browser.close();
      }
      if (shortTmp) fs.rmSync(shortTmp, { recursive: true, force: true });
    },
  };
}

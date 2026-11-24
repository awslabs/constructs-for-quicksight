// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/* eslint-disable @typescript-eslint/no-explicit-any */
import * as fs from 'node:fs';
import * as vm from 'node:vm';
import * as os from 'node:os';
import * as path from 'node:path';
import { FormulaJson, WIDGET_PAGE, injectFormulaPattern, stage, theInlineScript } from '../src';

export interface HarnessOptions {
  /** location.search, "?table=..." or "". */
  readonly search: string;
  /** fetch(path) answers from here, keyed by the exact path the page asks for; anything else is a 404. */
  readonly fetch?: { [key: string]: unknown };
  /** Pipeline mode needs d3; "recording" gives a chainable recorder, "absent" (default) none. */
  readonly d3?: 'absent' | 'recording';
  /** The script to run; defaults to the page's own inline script, extracted now. */
  readonly script?: string;
}

export interface SvgRecord {
  elements: string[];
  texts: string[];
  attrs: [string, string, string][];
}

export interface HarnessResult {
  uncaught: { name: string; message: string } | null;
  renderer_calls: string[];
  body_class: string;
  error_boxes: string[][];
  tables: number;
  body_rows: number;
  dataset_nodes: string[];
  field_rows: string[];
  freshness_badges: string[];
  katex_calls: string[];
  /** The options object of each katex.render call, parallel to katex_calls. */
  katex_options: unknown[];
  /** The custom properties the page set on the document element. */
  root_vars: { [name: string]: string };
  /** Each exception renderTree threw, by constructor name, recorded before the page's own catch turns it into an error box. */
  tree_exceptions: { name: string; message: string }[];
  /** The color the page set on each rendered formula, in document order; null where it never set one. */
  katex_colors: (string | null)[];
  params_read: string[];
  fetch_calls: string[];
  undeclared_reads: string[];
  svg: SvgRecord | null;
  document_text: string;
  /** Rendered formulas anywhere in the document, #formula included. */
  document_katex_spans: number;
}

type Listener = (event: { type: string }) => void;

const RENDERERS = ['renderTree', 'renderPipeline', 'buildTable'];

/** Window properties whose value another site, another tab or an earlier page can set. */
export const EXTERNAL_WINDOW_INPUTS = [
  'name',
  'opener',
  'origin',
  'frameElement',
  'history',
  'navigator',
  'clientInformation',
  'localStorage',
  'sessionStorage',
  'indexedDB',
  'caches',
  'cookieStore',
  'addEventListener',
  'removeEventListener',
  'postMessage',
  'onmessage',
  'onmessageerror',
  'onhashchange',
  'onpopstate',
  'onstorage',
  'performance',
  'PerformanceObserver',
  'PerformanceNavigationTiming',
  'ReportingObserver',
  'navigation',
  'XMLHttpRequest',
  'WebSocket',
  'WebSocketStream',
  'WebTransport',
  'RTCPeerConnection',
  'EventSource',
  'BroadcastChannel',
  'Worker',
  'SharedWorker',
  'importScripts',
];

function strictObject<T extends object>(label: string, target: T, undeclaredReads: string[]): T {
  return new Proxy(target, {
    get(t, key, receiver) {
      if (typeof key === 'symbol' || key in t) return Reflect.get(t, key, receiver);
      undeclaredReads.push(`${label}.${String(key)}`);
      throw new TypeError(`the widget harness does not model ${label}.${String(key)}`);
    },
  });
}

function trapExternalWindowInputs(
  sandbox: { [key: string]: unknown },
  undeclaredReads: string[],
): void {
  for (const key of EXTERNAL_WINDOW_INPUTS) {
    Object.defineProperty(sandbox, key, {
      get() {
        undeclaredReads.push(`window.${key}`);
        throw new TypeError(`the widget harness does not model window.${key}`);
      },
      set() {
        undeclaredReads.push(`window.${key} (assigned)`);
        throw new TypeError(`the widget harness does not model window.${key}`);
      },
    });
  }
}

function recordingSearchParams(paramsRead: string[]) {
  const keysOf = (params: URLSearchParams) =>
    Array.from(URLSearchParams.prototype.keys.call(params));
  return class RecordingSearchParams extends URLSearchParams {
    override get(name: string) {
      paramsRead.push(String(name));
      return super.get(name);
    }
    override getAll(name: string) {
      paramsRead.push(String(name));
      return super.getAll(name);
    }
    override has(name: string) {
      paramsRead.push(String(name));
      return super.has(name);
    }
    override forEach(
      callback: (value: string, key: string, parent: URLSearchParams) => void,
      thisArg?: unknown,
    ) {
      paramsRead.push(...keysOf(this));
      return super.forEach(callback, thisArg);
    }
    override entries() {
      paramsRead.push(...keysOf(this));
      return super.entries();
    }
    override keys() {
      paramsRead.push(...keysOf(this));
      return super.keys();
    }
    override values() {
      paramsRead.push(...keysOf(this));
      return super.values();
    }
    override toString() {
      paramsRead.push(...keysOf(this));
      return super.toString();
    }
    override [Symbol.iterator]() {
      paramsRead.push(...keysOf(this));
      return super[Symbol.iterator]();
    }
  };
}

// Nodes are strict like document: a constructor that returns an object hands that object to
// "new", so every node the page or the harness creates is the proxy, and methods run with it as
// "this". Assigning a property is not a read and passes; reading it back afterward is modeled.
class TextNode {
  nodeType = 3;
  data: string;
  parentNode: any = null;
  constructor(text: unknown, undeclaredReads: string[]) {
    this.data = String(text);
    return strictObject('#text', this, undeclaredReads);
  }
  get textContent() {
    return this.data;
  }
  set textContent(value: unknown) {
    this.data = String(value);
  }
}

class Element {
  nodeType = 1;
  tagName: string;
  childNodes: any[] = [];
  parentNode: any = null;
  className = '';
  id = '';
  listeners: Record<string, Listener[]> = {};
  style: {
    setProperty(name: string, value: unknown): void;
    getPropertyValue(name: string): string;
    vars: Record<string, string>;
    [key: string]: any;
  };
  private readonly reads: string[];
  constructor(tagName: string, undeclaredReads: string[]) {
    this.tagName = String(tagName).toUpperCase();
    this.reads = undeclaredReads;
    const vars: Record<string, string> = {};
    this.style = {
      vars,
      setProperty(name: string, value: unknown) {
        vars[name] = String(value);
      },
      getPropertyValue(name: string) {
        return vars[name] || '';
      },
    };
    return strictObject(this.tagName.toLowerCase(), this, undeclaredReads);
  }
  appendChild(child: any) {
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  get textContent(): string {
    return this.childNodes.map((c: any) => c.textContent).join('');
  }
  set textContent(value: unknown) {
    this.childNodes = [];
    if (value !== null && value !== undefined && value !== '') {
      this.appendChild(new TextNode(value, this.reads));
    }
  }
  addEventListener(type: string, fn: Listener) {
    (this.listeners[type] = this.listeners[type] || []).push(fn);
  }
  descendants(): any[] {
    const out: any[] = [];
    const walk = (node: any) => {
      for (const c of node.childNodes) {
        if (c.nodeType === 1) {
          out.push(c);
          walk(c);
        }
      }
    };
    walk(this);
    return out;
  }
  matches(selector: string): boolean {
    // "tag", ".cls" and "tag.cls" only.
    const [tag, cls] = selector.split('.');
    if (tag && this.tagName !== tag.toUpperCase()) return false;
    if (cls && !this.className.split(/\s+/).includes(cls)) return false;
    return true;
  }
  querySelectorAll(selector: string): any[] {
    return this.descendants().filter((e) => e.matches(selector));
  }
  querySelector(selector: string): any {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function makeDocument(undeclaredReads: string[]) {
  const listeners: Record<string, Listener[]> = {};
  const byId: Record<string, any> = {};
  const documentElement = new Element('html', undeclaredReads);
  const body = new Element('body', undeclaredReads);
  const root = new Element('div', undeclaredReads);
  root.id = 'table-root';
  byId['table-root'] = root;
  body.appendChild(root);
  documentElement.appendChild(body);
  return {
    documentElement,
    body,
    createElement: (tag: string) => new Element(tag, undeclaredReads),
    createElementNS: (_ns: string, tag: string) => new Element(tag, undeclaredReads),
    createTextNode: (text: unknown) => new TextNode(text, undeclaredReads),
    getElementById: (id: string) => byId[id] || null,
    addEventListener(type: string, fn: Listener) {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    fire(type: string) {
      for (const fn of listeners[type] || []) fn({ type });
    },
  };
}

/** A d3 whose selections record what the page appends, sets and writes, and otherwise do nothing. */
function recordingD3(record: SvgRecord) {
  const node = (name: string): any => {
    record.elements.push(name);
    const self: any = {
      append(child: string) {
        return node(child);
      },
      attr(key: string, value: unknown) {
        record.attrs.push([name, key, String(value)]);
        return self;
      },
      text(value: unknown) {
        record.texts.push(String(value));
        return self;
      },
    };
    return self;
  };
  return { select: (_el: unknown) => node('svg') };
}

export function tableSearch(...values: string[]): string {
  return '?' + values.map((value) => 'table=' + encodeURIComponent(value)).join('&');
}

/** The page's inline script as stage() writes it: the formula pattern injected at the marker. */
export function widgetScript(): string {
  return theInlineScript(injectFormulaPattern(fs.readFileSync(WIDGET_PAGE, 'utf8')));
}

/** Run a script as the page's inline script and return everything the harness recorded, unchecked. */
export async function runScript(
  options: HarnessOptions & { script: string },
): Promise<HarnessResult> {
  const undeclaredReads: string[] = [];
  const served = options.fetch ?? {};
  const fetchCalls: string[] = [];
  const fetch = (path: unknown) => {
    fetchCalls.push(String(path));
    return Promise.resolve(
      Object.prototype.hasOwnProperty.call(served, String(path))
        ? // A real response body parses to a fresh object each time; the page edits its payload in place.
          {
            ok: true,
            status: 200,
            json: () => Promise.resolve(structuredClone(served[String(path)])),
          }
        : { ok: false, status: 404, json: () => Promise.reject(new Error('no body')) },
    );
  };
  const document: any = strictObject('document', makeDocument(undeclaredReads), undeclaredReads);
  const katexCalls: string[] = [];
  const katexOptions: unknown[] = [];
  const katex = {
    render(tex: unknown, el: any, options?: unknown) {
      katexCalls.push(String(tex));
      katexOptions.push(options);
      const span = document.createElement('span');
      span.className = 'katex';
      span.textContent = tex;
      el.appendChild(span);
    },
  };
  const paramsRead: string[] = [];
  const svgRecord: SvgRecord | null =
    options.d3 === 'recording' ? { elements: [], texts: [], attrs: [] } : null;

  const sandbox: { [key: string]: unknown } = {
    document,
    location: strictObject(
      'location',
      { __proto__: null, search: options.search },
      undeclaredReads,
    ),
    getComputedStyle: (el: any) => el.style,
    URLSearchParams: recordingSearchParams(paramsRead),
    TextDecoder,
    atob,
    katex,
    fetch,
    console,
    Date,
    Math,
  };
  if (svgRecord) sandbox.d3 = recordingD3(svgRecord);
  trapExternalWindowInputs(sandbox, undeclaredReads);
  const windowObject = strictObject('window', sandbox, undeclaredReads);
  for (const alias of ['window', 'self', 'top', 'parent', 'frames']) sandbox[alias] = windowObject;
  const context = vm.createContext(sandbox);

  const result: HarnessResult = {
    uncaught: null,
    renderer_calls: [],
    body_class: '',
    error_boxes: [],
    tables: 0,
    body_rows: 0,
    dataset_nodes: [],
    field_rows: [],
    freshness_badges: [],
    katex_calls: katexCalls,
    katex_options: katexOptions,
    root_vars: {},
    tree_exceptions: [],
    katex_colors: [],
    params_read: [],
    fetch_calls: fetchCalls,
    undeclared_reads: undeclaredReads,
    svg: svgRecord,
    document_text: '',
    document_katex_spans: 0,
  };
  try {
    vm.runInContext(options.script, context, { filename: 'katex_widget.html inline script' });
    // Top-level function declarations are properties of the context's global object, and the
    // page's own calls look them up there at call time, so replacing the property puts the
    // wrapper on every route without editing the page.
    for (const name of RENDERERS) {
      const real = (context as any)[name];
      if (typeof real !== 'function') continue;
      (context as any)[name] = function (this: unknown, ...args: unknown[]) {
        result.renderer_calls.push(name);
        try {
          return real.apply(this, args);
        } catch (error: any) {
          if (name === 'renderTree') {
            result.tree_exceptions.push({
              name: error && error.constructor ? error.constructor.name : typeof error,
              message: String(error && error.message),
            });
          }
          throw error;
        }
      };
    }
    document.fire('DOMContentLoaded');
  } catch (error: any) {
    result.uncaught = {
      name: error && error.constructor ? error.constructor.name : typeof error,
      message: String(error && error.message),
    };
  }
  // The table route renders from promise callbacks. A macrotask runs only after every queued
  // microtask has drained, so one is enough for fetch().then().then() to finish.
  await new Promise((resolve) => setImmediate(resolve));

  const root = document.getElementById('table-root');
  result.body_class = document.body.className;
  result.error_boxes = root
    .querySelectorAll('.error-box')
    .map((box: any) => box.childNodes.map((c: any) => c.textContent));
  result.tables = root.querySelectorAll('table').length;
  result.body_rows = root
    .querySelectorAll('tbody')
    .reduce((n: number, tbody: any) => n + tbody.querySelectorAll('tr').length, 0);
  // A dataset node's first child is its <summary>, whose first child is the title text.
  result.dataset_nodes = root
    .querySelectorAll('.ds-node')
    .map((node: any) => node.childNodes[0].childNodes[0].textContent.trim());
  result.field_rows = root
    .querySelectorAll('.field-row')
    .map((row: any) => row.childNodes[0].textContent);
  result.freshness_badges = root
    .querySelectorAll('.freshness')
    .map((badge: any) => badge.textContent);
  result.root_vars = { ...document.documentElement.style.vars };
  result.katex_colors = root
    .querySelectorAll('span.katex')
    .map((span: any) => (span.style.color === undefined ? null : String(span.style.color)));
  result.params_read = Array.from(new Set(paramsRead));
  result.document_text = document.documentElement.textContent;
  result.document_katex_spans = document.documentElement.querySelectorAll('span.katex').length;
  return result;
}

/** Run the page's own script. Fails when it threw outside its own handling or read anything the harness does not model. */
export async function runPage(options: HarnessOptions): Promise<HarnessResult> {
  const result = await runScript({ ...options, script: options.script ?? widgetScript() });
  if (result.uncaught) {
    throw new Error(
      `the page's script threw outside its own error handling: ${result.uncaught.name}: ${result.uncaught.message}`,
    );
  }
  if (result.undeclared_reads.length) {
    throw new Error(
      `the page read ${JSON.stringify(result.undeclared_reads)}. Its only external input is new URLSearchParams(location.search) and the fetch of a gated table value; anything else is a value another site or tab can set.`,
    );
  }
  return result;
}

/**
 * The inline script of the widget page as stage() writes it into a fresh output directory, found by the
 * content-hashed name stage() returns. It is the script a browser is served, so a page that passes under the source
 * copy and fails under the staged one shows up here.
 */
export function stagedWidgetScript(): string {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfq-staged-widget-'));
  try {
    const names = stage(outDir);
    return theInlineScript(fs.readFileSync(path.join(outDir, 'static', names.widget), 'utf8'));
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

/** Appears nowhere in the page or in any real formula file. */
export const REFUSAL_TOKEN = 'zqtoken';

/** What a test serves at a refused value: a formula table that shows the token if the page renders it. */
export function refusalPayload() {
  return FormulaJson.table({
    title: REFUSAL_TOKEN,
    columns: [REFUSAL_TOKEN],
    katexColumns: [0],
    rows: [[`\\textsf{${REFUSAL_TOKEN}}`]],
  });
}

/** The page fetched this value, unchanged, and nothing else: how a test reads "accepted". */
export function pageFetchedOnly(result: HarnessResult, value: string): boolean {
  return result.fetch_calls.length === 1 && result.fetch_calls[0] === value;
}

/** The page's top-level functions (prepareLatex, escTextChars, ...) bound in a fresh context, for the real-KaTeX arm. */
export function widgetFunctions(): Record<string, (...args: any[]) => any> {
  const sandbox: { [key: string]: unknown } = { document: { addEventListener() {} }, console };
  const context = vm.createContext(sandbox);
  vm.runInContext(widgetScript(), context, { filename: 'katex_widget.html inline script' });
  const out: Record<string, (...args: any[]) => any> = {};
  for (const name of [
    'prepareLatex',
    'escTextChars',
    'escText',
    'resolveChipRefs',
    'splitOrInCases',
    'hashStr',
    'isDark',
  ]) {
    if (typeof (context as any)[name] === 'function') out[name] = (context as any)[name];
  }
  return out;
}

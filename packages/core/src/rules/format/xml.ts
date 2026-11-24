// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * First well-formedness problem of an XML string, or undefined. Checks balance, attribute quoting,
 * entities, closing tags, text and CDATA outside the root, and bare & or <; not namespaces or DTDs.
 * Every tag or entity name a message carries goes through `quote`, so the caller decides how much of
 * a name taken from the definition reaches a finding.
 */
export function xmlProblem(
  text: string,
  quote: (name: string) => string = (name) => name,
): string | undefined {
  const stack: string[] = [];
  let i = 0;
  let sawRoot = false;
  const ENTITY = /^&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/;
  const outsideRoot = (at: number) =>
    sawRoot
      ? `content after the root element at offset ${at}`
      : `bare text before the root element at offset ${at}`;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '<') {
      if (text.startsWith('<!--', i)) {
        const e = text.indexOf('-->', i);
        if (e < 0) return `unclosed comment at offset ${i}`;
        i = e + 3;
        continue;
      }
      if (text.startsWith('<![CDATA[', i)) {
        if (stack.length === 0) return `CDATA section outside the root element at offset ${i}`;
        const e = text.indexOf(']]>', i);
        if (e < 0) return `unclosed CDATA at offset ${i}`;
        i = e + 3;
        continue;
      }
      if (text.startsWith('<?', i)) {
        const e = text.indexOf('?>', i);
        if (e < 0) return `unclosed processing instruction at offset ${i}`;
        i = e + 2;
        continue;
      }
      const m = /^<(\/?)([A-Za-z_][\w.:-]*)/.exec(text.slice(i));
      if (!m) return `bare < at offset ${i}; write &lt;`;
      let j = i + m[0].length;
      if (m[1]) {
        let end = j;
        while (/\s/.test(text[end] ?? '')) end++;
        if (text[end] !== '>') {
          return text.indexOf('>', j) < 0
            ? `unclosed closing tag at offset ${i}`
            : `closing tag </${quote(m[2])}> is malformed at offset ${end}`;
        }
        const open = stack.pop();
        if (open !== m[2]) {
          return open
            ? `closing tag </${quote(m[2])}> does not match <${quote(open)}>`
            : `closing tag </${quote(m[2])}> has no open element`;
        }
        i = end + 1;
        continue;
      }
      if (sawRoot && stack.length === 0) return `content after the root element at offset ${i}`;
      // attributes
      for (;;) {
        while (/\s/.test(text[j] ?? '')) j++;
        if (text[j] === '>') {
          stack.push(m[2]);
          sawRoot = true;
          j++;
          break;
        }
        if (text.startsWith('/>', j)) {
          sawRoot = true;
          j += 2;
          break;
        }
        const a = /^([A-Za-z_][\w.:-]*)\s*=\s*/.exec(text.slice(j));
        if (!a) return `malformed tag at offset ${j}`;
        j += a[0].length;
        const q = text[j];
        if (q !== '"' && q !== "'") return `unquoted attribute value at offset ${j}`;
        const close = text.indexOf(q, j + 1);
        if (close < 0) return `unclosed attribute value at offset ${j}`;
        const v = text.slice(j + 1, close);
        if (v.includes('<')) return `bare < in attribute value at offset ${j}`;
        for (let k = v.indexOf('&'); k >= 0; k = v.indexOf('&', k + 1)) {
          if (!ENTITY.test(v.slice(k))) return `undefined entity at offset ${j + 1 + k}`;
        }
        j = close + 1;
      }
      i = j;
      continue;
    }
    if (stack.length === 0 && !/\s/.test(ch)) return outsideRoot(i);
    if (ch === '&') {
      const e = ENTITY.exec(text.slice(i));
      if (!e) {
        const name = /^&[^;\s<]{0,20};?/.exec(text.slice(i))?.[0] ?? '&';
        return name.endsWith(';') && name.length > 2
          ? `undefined entity ${quote(name)} at offset ${i}`
          : `bare & at offset ${i}; write &amp;`;
      }
      i += e[0].length;
      continue;
    }
    i++;
  }
  if (stack.length) return `unclosed element <${quote(stack[stack.length - 1])}>`;
  if (!sawRoot) return 'no root element';
  return undefined;
}

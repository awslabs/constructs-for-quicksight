// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { xmlProblem } from '../../src/rules/format/xml';

describe('xmlProblem', () => {
  test.each([
    '<text>Revenue</text>',
    '<visual-title>Units &amp; Revenue</visual-title>',
    '<text><b>Bold</b> and <i>italic</i> &#169; &#xA9; &lt;x&gt;</text>',
    '<text a="1" b=\'2\'/>',
    '<?xml version="1.0"?><text>hi</text>',
    '<text><!-- a comment --><![CDATA[a & b < c]]></text>',
    '<p>Overview</p>',
    '<text><a href="https://example.com/home">home</a></text>',
    '<text>a</text >',
    '<!-- lead --><text>x</text><!-- trail -->',
  ])('well-formed: %s', (s) => expect(xmlProblem(s)).toBeUndefined());
  test.each([
    ['<text>Units & Revenue</text>', 'bare & at offset 12; write &amp;'],
    ['<text>a < b</text>', 'bare < at offset 8; write &lt;'],
    ['<text>open', 'unclosed element <text>'],
    ['<text></span>', 'closing tag </span> does not match <text>'],
    ['<text a=1></text>', 'unquoted attribute value at offset 8'],
    ['<text>&nbsp;</text>', 'undefined entity &nbsp; at offset 6'],
    ['', 'no root element'],
    ['plain text', 'bare text before the root element at offset 0'],
    ['<a></a><b></b>', 'content after the root element at offset 7'],
    ['<text><b>x</b junk></text>', 'closing tag </b> is malformed at offset 14'],
    ['<text><b>x</b<i></text>', 'closing tag </b> is malformed at offset 13'],
    ['&amp;<text>x</text>', 'bare text before the root element at offset 0'],
    ['<text>x</text>&amp;', 'content after the root element at offset 14'],
    ['<![CDATA[x]]><text>x</text>', 'CDATA section outside the root element at offset 0'],
    ['<text>x</text><![CDATA[x]]>', 'CDATA section outside the root element at offset 14'],
  ])('malformed: %s', (s, msg) => expect(xmlProblem(s)).toBe(msg));
  test('tag and entity names in a message go through the caller-supplied quote', () => {
    const up = (name: string) => name.toUpperCase();
    expect(xmlProblem('<text></span>', up)).toBe('closing tag </SPAN> does not match <TEXT>');
    expect(xmlProblem('</span>', up)).toBe('closing tag </SPAN> has no open element');
    expect(xmlProblem('<text>open', up)).toBe('unclosed element <TEXT>');
    expect(xmlProblem('<text>&nbsp;</text>', up)).toBe('undefined entity &NBSP; at offset 6');
    expect(xmlProblem('<text><b>x</b junk></text>', up)).toBe(
      'closing tag </B> is malformed at offset 14',
    );
  });
});

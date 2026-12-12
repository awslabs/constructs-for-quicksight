// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import {
  fencesOf,
  flat,
  headingsOf,
  inOneSentence,
  itemOf,
  missingPhrases,
  namedItemsOf,
  proseOf,
  sectionOf,
  sentencesOf,
  subsectionOf,
} from './markdown';

// The readers of test/support/markdown.ts cut a document at its headings and fences. These tests run them on a planted document.

const doc = [
  '# Title',
  '',
  'intro',
  '',
  '## Alpha',
  '',
  'alpha text',
  '',
  '### First',
  '',
  'one',
  '',
  '### Second',
  '',
  'two',
  '',
  '## Beta',
  '',
  'beta text',
  '',
].join('\n');

describe('the markdown readers of the release tests', () => {
  test('a section runs to the next heading of its level, the last one to the end, and a heading that is not there gives the empty string (planted control)', () => {
    expect(sectionOf(doc, 'Alpha')).toBe(
      'Alpha\n\nalpha text\n\n### First\n\none\n\n### Second\n\ntwo\n',
    );
    expect(sectionOf(doc, 'Beta')).toBe('Beta\n\nbeta text\n');
    expect(sectionOf(doc, 'Gamma')).toBe('');
    // The title is a heading of the first level and is no section.
    expect(sectionOf(doc, 'Title')).toBe('');
  });

  test('a subsection runs to the next heading of the third level, the last one to the end of its section, and a heading that is not there gives the empty string', () => {
    const alpha = sectionOf(doc, 'Alpha');
    expect(subsectionOf(alpha, 'First')).toBe('First\n\none\n');
    expect(subsectionOf(alpha, 'Second')).toBe('Second\n\ntwo\n');
    expect(subsectionOf(alpha, 'Third')).toBe('');
    // A subsection is found in the section it is asked of and in no other.
    expect(subsectionOf(sectionOf(doc, 'Beta'), 'First')).toBe('');
  });

  test('a heading is a whole line: one that starts with the same words is another section, a line in a fenced block is none, and the first line counts (planted control)', () => {
    const text = [
      '## Alphabet',
      'in the alphabet',
      '',
      '## Alpha',
      'in alpha',
      '```md',
      '## Not a heading',
      '```',
      'after the fence',
      '',
      '## Empty',
      '## Last',
      'the end',
      '',
    ].join('\n');
    // The first line of the text is a heading, and Alpha is not Alphabet whichever comes first.
    expect(sectionOf(text, 'Alphabet')).toBe('Alphabet\nin the alphabet\n');
    expect(sectionOf(text, 'Alpha')).toBe(
      'Alpha\nin alpha\n```md\n## Not a heading\n```\nafter the fence\n',
    );
    expect(sectionOf(text, 'Alph')).toBe('');
    // A line in a fenced block starts no section and ends none.
    expect(sectionOf(text, 'Not a heading')).toBe('');
    // A section with nothing under it is its heading, which a section that is not there is not.
    expect(sectionOf(text, 'Empty')).toBe('Empty');
    expect(sectionOf(text, 'Last')).toBe('Last\nthe end\n');
    // A heading of the first level ends a section, a tab may follow the signs, and the lines of a CRLF text are read.
    expect(sectionOf('## A\nx\n# B\ny\n', 'A')).toBe('A\nx');
    expect(sectionOf('##\tA\nx\n', 'A')).toBe('A\nx\n');
    expect(sectionOf('## A\r\nx\r\n## B\r\n', 'A')).toMatch(/^A\r\nx/);
    expect(sectionOf('#### A\nx\n', 'A')).toBe('');
  });

  test('a subsection is found by the whole line of its heading, and a heading in a fenced block is none (planted control)', () => {
    const section = [
      'Alpha',
      '### Firstly',
      'x',
      '### First',
      'y',
      '```',
      '### Not one',
      '```',
      '### Next',
      'z',
      '',
    ].join('\n');
    expect(subsectionOf(section, 'First')).toBe('First\ny\n```\n### Not one\n```');
    expect(subsectionOf(section, 'Firstly')).toBe('Firstly\nx');
    expect(subsectionOf(section, 'Not one')).toBe('');
    expect(subsectionOf(section, 'Next')).toBe('Next\nz\n');
    // The first line of a section may be its subsection, which is the case that a search for a line feed first misses.
    expect(subsectionOf('### A\nx\n', 'A')).toBe('A\nx\n');
  });

  test('two headings of one level with the same title are an error, and one that stands once, one of another level and one in a fenced block read as before (planted control)', () => {
    const twice = '## Same\nfirst\n\n## Other\nbetween\n\n## Same\nsecond\n';
    // Either section could be the one that is meant, so neither is read.
    expect(() => sectionOf(twice, 'Same')).toThrow(
      '2 headings of level 2 have the title "Same", and at most one may',
    );
    // A title that stands once is read as before, and a title that is not there is still the empty string.
    expect(sectionOf(twice, 'Other')).toBe('Other\nbetween\n');
    expect(sectionOf('## Same\nonly\n', 'Same')).toBe('Same\nonly\n');
    expect(sectionOf(twice, 'Missing')).toBe('');
    // The same title at another level is another heading, and a heading in a fenced block is none.
    expect(sectionOf('## Same\nx\n### Same\ny\n', 'Same')).toBe('Same\nx\n### Same\ny\n');
    expect(subsectionOf('Same\nx\n### Same\ny\n', 'Same')).toBe('Same\ny\n');
    expect(sectionOf('## Same\nx\n```md\n## Same\n```\ny\n', 'Same')).toBe(
      'Same\nx\n```md\n## Same\n```\ny\n',
    );
    // A subsection that its section names twice is an error as well, and the other one of the section is read.
    const section = 'Alpha\n### Same\nx\n### Other\ny\n### Same\nz\n';
    expect(() => subsectionOf(section, 'Same')).toThrow(
      '2 headings of level 3 have the title "Same", and at most one may',
    );
    expect(subsectionOf(section, 'Other')).toBe('Other\ny');
  });

  test('every heading is read as markdown reads it: up to three spaces of indentation, a space or a tab or several after the hashes, a closing run of hashes dropped, and none inside a fenced block (planted control)', () => {
    const text = [
      '## One',
      ' ## Two',
      '   ### Three ###',
      '##  Four',
      '##\tFive',
      '    ## indented code',
      '##Six',
      '```md',
      '## Seven in a fence',
      '```',
      '###### Eight',
      '####### too many',
      '',
    ].join('\n');
    expect(headingsOf(text)).toEqual([
      { level: 2, title: 'One', line: '## One' },
      { level: 2, title: 'Two', line: ' ## Two' },
      { level: 3, title: 'Three', line: '   ### Three ###' },
      { level: 2, title: 'Four', line: '##  Four' },
      { level: 2, title: 'Five', line: '##\tFive' },
      { level: 6, title: 'Eight', line: '###### Eight' },
    ]);
    // A carriage return before a line feed is no part of the line, and a heading on the last line with no line feed after it is read.
    expect(headingsOf('## A\r\ntext\r\n## B')).toEqual([
      { level: 2, title: 'A', line: '## A' },
      { level: 2, title: 'B', line: '## B' },
    ]);
    expect(headingsOf('no heading')).toEqual([]);
  });

  test('white space of any run is one space, so that a wrapped sentence is one string', () => {
    expect(flat('a\n  b\t\tc   d')).toBe('a b c d');
    expect(flat('')).toBe('');
  });

  test('every fenced block is read whatever language its fence names, and the text between the fences is none (planted control)', () => {
    const text = [
      'before',
      '```sh',
      'echo one',
      '```',
      'between',
      '```',
      'plain',
      '```',
      '```ts-node',
      'two lines',
      'of code',
      '```',
      'after',
      '',
    ].join('\n');
    expect(fencesOf(text)).toEqual(['echo one\n', 'plain\n', 'two lines\nof code\n']);
    expect(fencesOf('no fence here')).toEqual([]);
  });

  test('a fence may carry any info line, a block runs from its fence to the one that closes it, and a line that is no fence closes nothing (planted control)', () => {
    const text = [
      '```sh title="a b"',
      'one',
      '```',
      '```c++',
      'two',
      '```',
      '~~~',
      'three',
      '~~~',
      '````md',
      '```',
      'inner',
      '```',
      '````',
      '   ```sh',
      '   indented',
      '   ```',
      'a ```inline``` span is no fence',
      '```sh',
      'open',
      '',
    ].join('\n');
    expect(fencesOf(text)).toEqual([
      'one\n',
      'two\n',
      'three\n',
      '```\ninner\n```\n',
      '   indented\n',
      'open\n',
    ]);
    // The line "```js" has an info line, so it does not close the block that "```sh" opened.
    expect(fencesOf('```sh\nx\n```js\ny\n```\nz\n')).toEqual(['x\n```js\ny\n']);
    // A carriage return before a line feed is no part of a line.
    expect(fencesOf('```sh\r\nx\r\n```\r\n')).toEqual(['x\n']);
    // Backticks that open and close a span on one line are no fence, and a fence of tildes is closed by tildes only.
    expect(fencesOf('```span``` at the start of a line\n```sh\nx\n```\n')).toEqual(['x\n']);
    expect(fencesOf('~~~\nx\n```\ny\n~~~\n')).toEqual(['x\n```\ny\n']);
  });

  test('the prose of a text is its lines outside the fenced blocks, a block leaves one blank line, and a line inside a block is none (planted control)', () => {
    const text = [
      'intro',
      '```sh',
      'pip install cfq-core',
      '```',
      'between',
      '~~~',
      'also code',
      '~~~',
      'outro',
      '',
    ].join('\n');
    expect(proseOf(text)).toBe(['intro', '', 'between', '', 'outro', ''].join('\n'));
    // A block that no fence closes runs to the end of the text, whatever its fence says after the backticks.
    expect(proseOf('a\n```sh title="x"\nb\n')).toBe('a\n');
    // A carriage return before a line feed is no part of a line.
    expect(proseOf('a\r\n```\r\nb\r\n```\r\nc')).toBe('a\n\nc');
    // Backticks that open and close a span on one line are no fence: the line is prose, and a text with no fence is all prose.
    expect(proseOf('```span``` is prose\nnext')).toBe('```span``` is prose\nnext');
    expect(proseOf('no fence')).toBe('no fence');
  });

  test('the items of a list that start with a backticked name are read with their continuation lines, and a paragraph in column 0 ends the item (planted control)', () => {
    const list = [
      'The jobs run in this order:',
      '',
      '1. `first` does one thing,',
      '   and goes on over two lines.',
      '2. `second-job` does another.',
      '',
      '   A second paragraph of the same item.',
      '',
      'A paragraph of the text that is no part of the list.',
      '- `third` is a bullet and no numbered item.',
      '',
    ].join('\n');
    expect(namedItemsOf(list)).toEqual([
      { number: 1, name: 'first', text: '1. `first` does one thing, and goes on over two lines.' },
      {
        number: 2,
        name: 'second-job',
        text: '2. `second-job` does another. A second paragraph of the same item.',
      },
    ]);
    expect(namedItemsOf('no list here')).toEqual([]);
  });

  test('the phrases that a text lacks are listed in the order given, and a line break inside a phrase or the text is no difference (planted control)', () => {
    const text = 'the job stops\nunless the files\n  are the staged ones';
    expect(missingPhrases(text, ['the job stops unless', 'are the staged ones'])).toEqual([]);
    expect(
      missingPhrases(text, ['the files are the staged', 'is a phrase of none', 'unless the files']),
    ).toEqual(['is a phrase of none']);
    expect(missingPhrases('', [])).toEqual([]);
    expect(missingPhrases('', ['a'])).toEqual(['a']);
  });

  test('a list item is read from its first line to the line before the next item or heading, a paragraph in column 0 after a blank line ends it, and a sub-item or a second paragraph belongs to it (planted control)', () => {
    const list = [
      '- first item, over',
      '  two lines',
      '- second item',
      '',
      '  with a second paragraph,',
      '  - and a sub-item',
      '',
      'A paragraph of the text that is no part of the list.',
      '- third item',
      '### A heading',
      '- fourth item',
      '',
    ].join('\n');
    expect(itemOf(list, 'first item')).toBe('- first item, over two lines');
    expect(itemOf(list, 'second item')).toBe(
      '- second item with a second paragraph, - and a sub-item',
    );
    expect(itemOf(list, 'third item')).toBe('- third item');
    expect(itemOf(list, 'fourth item')).toBe('- fourth item');
    // What one item says is not found in the item beside it.
    expect(missingPhrases(itemOf(list, 'first item'), ['second item', 'two lines'])).toEqual([
      'second item',
    ]);
  });

  test('exactly one item starts with the opening: none or two throws, and a line in a fenced block, in the middle of an item or in the middle of a line starts none (planted control)', () => {
    // The same entry in an older release and in the newer one: a fragment of the older one must not stand for the newer one.
    const twice = [
      '## Unreleased',
      '',
      '- The owner claims the names.',
      '',
      '## 1.0.0: older',
      '',
      '- The owner claims the names, in an older sentence.',
      '',
    ].join('\n');
    expect(() => itemOf(twice, 'The owner claims the names')).toThrow(
      '2 list items start with "The owner claims the names", and exactly one must',
    );
    expect(() => itemOf(twice, 'Nobody claims')).toThrow(
      '0 list items start with "Nobody claims", and exactly one must',
    );
    const hidden = [
      '- Outer item that says',
      '  - The owner claims the names, as a sub-item',
      'in the middle: - The owner claims the names',
      '```md',
      '- The owner claims the names, in a fence',
      '```',
      '- The owner claims the names, as an item',
      '',
    ].join('\n');
    expect(itemOf(hidden, 'The owner claims the names')).toBe(
      '- The owner claims the names, as an item',
    );
    expect(itemOf('- the last item, with no line feed after it', 'the last')).toBe(
      '- the last item, with no line feed after it',
    );
    expect(itemOf('- an item\r\n  over two CRLF lines\r\n- next\r\n', 'an item')).toBe(
      '- an item over two CRLF lines',
    );
  });

  test('the sentences of a text are cut after a full stop, a question mark or an exclamation mark and a space, a wrapped line is no cut, and a stop inside a name ends nothing (planted control)', () => {
    const text =
      'One sentence,\n  over two lines. Is it two? Yes! `v1.0.0` and ci.yml stay whole.\n';
    expect(sentencesOf(text)).toEqual([
      'One sentence, over two lines.',
      'Is it two?',
      'Yes!',
      '`v1.0.0` and ci.yml stay whole.',
    ]);
    expect(sentencesOf('no stop')).toEqual(['no stop']);
    expect(sentencesOf(' \n ')).toEqual([]);
    expect(sentencesOf('')).toEqual([]);
  });

  test('a stop is followed by any closing quotes or brackets before the cut and they stay with the sentence they close, a plain stop still cuts, and a stop inside a name does not (planted control)', () => {
    // One text for each closer: a straight quote, a bracket of each kind and a curly quote (named by its code point, U+2018 and U+2019,
    // U+201C and U+201D). A reader that cuts only at a stop directly followed by a space would cut none of these, since the closer
    // stands between the stop and the space.
    for (const [open, close] of [
      ['"', '"'],
      ["'", "'"],
      ['(', ')'],
      ['[', ']'],
      ['{', '}'],
      [String.fromCodePoint(0x2018), String.fromCodePoint(0x2019)],
      [String.fromCodePoint(0x201c), String.fromCodePoint(0x201d)],
    ]) {
      const first = `Say ${open}no.${close}`;
      expect([first, sentencesOf(`${first} Then go.`)]).toEqual([first, [first, 'Then go.']]);
    }
    // A run of closers is one cut, whatever the kinds in it.
    expect(sentencesOf('He said (she wrote "yes.") Then left.')).toEqual([
      'He said (she wrote "yes.")',
      'Then left.',
    ]);
    // A plain stop still cuts, a stop inside a name does not, and a closer that no stop precedes cuts nothing.
    expect(sentencesOf('It is done. See ci.yml and v1.0.0 (both) for it.')).toEqual([
      'It is done.',
      'See ci.yml and v1.0.0 (both) for it.',
    ]);
  });

  test('the stop of e.g. or i.e. ends no sentence, in either case, and the sentences around one that holds it are still cut (planted control)', () => {
    // A reader that cuts at every stop directly followed by a space would cut each of the first four after the abbreviation.
    // The last one holds the stops inside quotes, which the closers must not turn into cuts either.
    for (const text of [
      'Use a tag, e.g. a v1.0.0 tag, to start it.',
      'It needs the owner, i.e. the person who tags it, to approve.',
      'E.g. a wheel is built here.',
      'I.e. the owner tags it.',
      'Names such as "e.g." and "i.e." stay whole.',
    ]) {
      expect([text, sentencesOf(text)]).toEqual([text, [text]]);
    }
    expect(sentencesOf('It is built. Use a tag, e.g. a v1.0.0 tag. Then stop.')).toEqual([
      'It is built.',
      'Use a tag, e.g. a v1.0.0 tag.',
      'Then stop.',
    ]);
  });

  test('a claim whose parts must stand together is met by one sentence that holds all of them and not by parts in two sentences (planted control)', () => {
    const parts = ['claims the names', 'with a first upload'];
    const one = 'The owner claims the names with a first upload.';
    const two = 'The owner claims the names. It is done with a first upload.';
    expect(inOneSentence(one, parts)).toBe(true);
    // A line that the text wraps is no cut between the parts.
    expect(inOneSentence(one.replace('the names', 'the\nnames'), parts)).toBe(true);
    // The parts stand in two sentences, or only one of them stands at all, or the text is empty.
    expect(inOneSentence(two, parts)).toBe(false);
    expect(inOneSentence('The owner claims the names.', parts)).toBe(false);
    expect(inOneSentence('', parts)).toBe(false);
    expect(inOneSentence('Anything at all.', [])).toBe(true);
  });

  test('a sentence that ends inside a quotation is cut there, so parts on either side of the cut are no claim of one sentence (planted control)', () => {
    const parts = ['claims the names', 'with a first upload'];
    // The first sentence closes with a quotation mark and the second one starts after it.
    const apart = 'The owner "claims the names." It is done with a first upload.';
    expect(inOneSentence(apart, parts)).toBe(false);
    // The same words in one sentence, with the quotation closed before its stop, are a claim.
    const together = 'The owner "claims the names" with a first upload.';
    expect(inOneSentence(together, parts)).toBe(true);
  });
});

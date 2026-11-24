// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Stands in for a core app: writes a minimal, valid assembly to CFQ_OUTDIR.
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.CFQ_OUTDIR;
if (!out) {
  console.error('CFQ_OUTDIR not set');
  process.exit(3);
}
fs.mkdirSync(out, { recursive: true });
// The file names are the ones cfq synth writes: the construct path percent-encoded, so app/Only is
// app%2FOnly. A real synth also writes a .gitignore of `*` into the assembly, which the reader skips.
fs.writeFileSync(path.join(out, '.gitignore'), '*\n');
fs.writeFileSync(
  path.join(out, 'app%2FOnly.cli-input.json'),
  JSON.stringify({ AwsAccountId: '{{account}}', FolderId: 'f1', Name: 'Only' }),
);
fs.writeFileSync(
  path.join(out, 'app%2FOnly.template.json'),
  JSON.stringify({ Resources: { Only: { Type: 'AWS::QuickSight::Folder', Properties: {} } } }),
);
fs.writeFileSync(
  path.join(out, 'manifest.json'),
  JSON.stringify({
    version: 1,
    resources: [
      {
        constructPath: 'app/Only',
        resourceType: 'Folder',
        resourceId: 'f1',
        files: { cliInput: 'app%2FOnly.cli-input.json', template: 'app%2FOnly.template.json' },
        dependsOn: [],
        findings: [],
      },
    ],
  }),
);

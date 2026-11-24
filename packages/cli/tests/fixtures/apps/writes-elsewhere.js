// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Writes a valid assembly to a sibling directory, then renames that directory over CFQ_OUTDIR. The
// assembly at CFQ_OUTDIR then reads as a good synth although the app never wrote into the directory
// the command prepared.
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.CFQ_OUTDIR;
if (!out) {
  console.error('CFQ_OUTDIR not set');
  process.exit(3);
}
const other = path.join(path.dirname(out), 'other');
fs.mkdirSync(other, { recursive: true });
fs.writeFileSync(path.join(other, '.gitignore'), '*\n');
fs.writeFileSync(
  path.join(other, 'app%2FOnly.cli-input.json'),
  JSON.stringify({ AwsAccountId: '{{account}}', FolderId: 'f1', Name: 'Only' }),
);
fs.writeFileSync(
  path.join(other, 'app%2FOnly.template.json'),
  JSON.stringify({ Resources: { Only: { Type: 'AWS::QuickSight::Folder', Properties: {} } } }),
);
fs.writeFileSync(
  path.join(other, 'manifest.json'),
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
fs.rmSync(out, { recursive: true, force: true });
fs.renameSync(other, out);

// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Stands in for a core app: writes a minimal, valid assembly with a run sidecar carrying a new run id
// to CFQ_OUTDIR, then sets the manifest's modification time far in the past. Only a check that
// ignores the clock accepts the result.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.CFQ_OUTDIR;
if (!out) {
  console.error('CFQ_OUTDIR not set');
  process.exit(3);
}
fs.mkdirSync(out, { recursive: true });
const files = {
  'app%2FOnly.cli-input.json': JSON.stringify({
    AwsAccountId: '{{account}}',
    FolderId: 'f1',
    Name: 'Only',
  }),
  'app%2FOnly.template.json': JSON.stringify({
    Resources: { Only: { Type: 'AWS::QuickSight::Folder', Properties: {} } },
  }),
  'manifest.json': JSON.stringify({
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
};
const hashes = {};
for (const [name, text] of Object.entries(files)) {
  fs.writeFileSync(path.join(out, name), text);
  hashes[name] = crypto.createHash('sha256').update(text).digest('hex');
}
fs.writeFileSync(path.join(out, '.gitignore'), '*\n');
fs.writeFileSync(
  path.join(out, 'manifest.run.json'),
  JSON.stringify({ version: 1, run: crypto.randomBytes(8).toString('hex'), files: hashes }),
);
const longAgo = new Date(Date.now() - 3_600_000);
fs.utimesSync(path.join(out, 'manifest.json'), longAgo, longAgo);

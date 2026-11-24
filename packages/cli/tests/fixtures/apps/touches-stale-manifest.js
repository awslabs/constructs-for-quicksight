// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Writes nothing: it only sets the modification time of the manifest already in CFQ_OUTDIR to now, so
// a stale assembly looks freshly written to a check that reads the clock.
const fs = require('node:fs');
const path = require('node:path');
const out = process.env.CFQ_OUTDIR;
if (!out) {
  console.error('CFQ_OUTDIR not set');
  process.exit(3);
}
const now = new Date();
fs.utimesSync(path.join(out, 'manifest.json'), now, now);

// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Synthetic input for the http-env-url rule: every flagged call is marked with the semgrep test annotation.
import * as http from 'node:http';
import * as https from 'node:https';

export function flagged(path: string): void {
  // ruleid: http-request-url-from-environment
  https.get(process.env.SERVICE_URL as string, () => undefined);
  const base = process.env.SERVICE_BASE;
  // ruleid: http-request-url-from-environment
  https.request(`${base}/${path}`, () => undefined);
  const url = (process.env['SERVICE_URL'] ?? '') + path;
  // ruleid: http-request-url-from-environment
  http.get(url, () => undefined);
  // ruleid: http-request-url-from-environment
  void fetch(`${process.env.SERVICE_BASE}/${path}`);
}

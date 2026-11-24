// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Synthetic input for the http-env-url rule: none of these lines is flagged. The annotation names the rule that
// must stay quiet on the line below it.
import * as http from 'node:http';
import * as https from 'node:https';

export function quiet(path: string, host: string): void {
  const region = process.env.SERVICE_REGION;
  // ok: http-request-url-from-environment
  https.get('https://example.invalid/status', () => undefined);
  // ok: http-request-url-from-environment
  https.request(`https://example.invalid/${path}`, () => undefined);
  // ok: http-request-url-from-environment
  http.get(host, () => undefined);
  // ok: http-request-url-from-environment
  void fetch('https://example.invalid/health');
  // The environment value is used, but not as the URL.
  // ok: http-request-url-from-environment
  console.log(region);
}

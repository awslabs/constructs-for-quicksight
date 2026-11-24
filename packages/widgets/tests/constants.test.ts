// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { CONTENT_URL_MAX, MARGIN_WARNING_THRESHOLD, PACKAGE_NAME } from '../src';

describe('the package name', () => {
  test('is the npm name, as every plain package exports it', () => {
    expect(PACKAGE_NAME).toBe('@cfq/widgets');
  });
});

describe('the ContentUrl limit', () => {
  test('is the documented maximum of CustomContentConfiguration.ContentUrl', () => {
    expect(CONTENT_URL_MAX).toBe(2048);
  });

  test('the early-warning band is one eighth of the limit and wider than the 224-character gap between an assigned CloudFront domain (29) and the longest DNS name (253)', () => {
    expect(MARGIN_WARNING_THRESHOLD).toBe(256);
    expect(MARGIN_WARNING_THRESHOLD).toBe(CONTENT_URL_MAX / 8);
    expect(MARGIN_WARNING_THRESHOLD).toBeGreaterThan(253 - 29);
  });
});

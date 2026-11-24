// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// A consumer on moduleResolution: node (node10), which ignores package.json `exports` and
// resolves `@cfq/core/errors` to the root shim errors.js / errors.d.ts.
// The brand test returns boolean, not a type predicate; a consumer casts after it.
import { ValidationError } from '@cfq/core/errors';

export function describeFailure(e: unknown): string {
  return ValidationError.isValidationError(e)
    ? `${(e as ValidationError).findings.length} finding(s)`
    : 'other';
}

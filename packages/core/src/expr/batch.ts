// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/**
 * The kept-scope batch entries of the expression checker: a caller that checks several expressions over one dataset
 * builds one scope and passes it to each call, so a sibling calculated field is typed once for all of them.
 *
 * This file is never exported from `src/index.ts`, so nothing in it reaches the `.jsii` assembly. TypeScript consumers
 * (`@cfq/mcp`) import it from the secondary entry point `@cfq/core/expr-batch` (the `exports` map in package.json).
 */
export type { SiblingScope } from './type-inference';
export { createSiblingScope, inferInScope } from './type-inference';
export { validateInScope } from './validator';

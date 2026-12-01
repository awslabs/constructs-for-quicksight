// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** The refusal an untyped member gets when the json list does not name it, with the entry to add. */
export const unlisted = (key: string): string =>
  `${key}: no type or $ref; if the member is a JSON document, add ${JSON.stringify(key)} to json in overrides.json`;

/** The refusal of a listed member whose node carries `keyword`, beside a description at most. */
export const bounded = (key: string, keyword: string, resource = ''): string =>
  `${key}: untyped node carries ${keyword}${resource === '' ? '' : ` (resource ${resource})`}; a JSON document carries no keyword but a description`;

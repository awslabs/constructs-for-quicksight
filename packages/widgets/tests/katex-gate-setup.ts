// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { createRecordDir } from './katex-gate';

/** Jest global setup: the directory the KaTeX arms record into. */
export default async function setup(): Promise<void> {
  createRecordDir(process.env);
}

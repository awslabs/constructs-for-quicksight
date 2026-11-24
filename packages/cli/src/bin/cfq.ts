#!/usr/bin/env node
// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { runCli, nodeIo } from '../run';

runCli(process.argv.slice(2), nodeIo()).then((code) => process.exit(code));

// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// Entry point of the projen task `synth-fixtures`: writes cdk.out/ for cfn-lint.
import * as path from 'node:path';
import { buildFixtureApp } from './full-stack';

// App reads CDK_OUTDIR when it is constructed, so the variable is set before buildFixtureApp() runs.
process.env.CDK_OUTDIR = path.resolve(__dirname, '..', '..', 'cdk.out');
const { app } = buildFixtureApp();
app.synth();

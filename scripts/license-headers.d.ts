// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

export declare const COMMENT_MARKER: Readonly<Record<string, string>>;
export declare const EXCLUDED_FILES: readonly string[];
export declare const EXCLUDED_PREFIXES: readonly string[];
export declare function filesMissingHeader(root: string): string[];
export declare function hasHeader(text: string, file: string): boolean;
export declare function headerLines(file: string): string[] | undefined;
export declare function inScope(file: string): boolean;
export declare function staleExclusions(root: string): string[];
export declare function trackedFiles(root: string): string[];
export declare function withHeader(text: string, file: string): string;

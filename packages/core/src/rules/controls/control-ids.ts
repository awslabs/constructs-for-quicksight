// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { asRecord } from '../layout/grid';

/** Control kinds a FilterControl or ParameterControl can be, as the definition keys them. */
export const CONTROL_KINDS = [
  'DateTimePicker',
  'Dropdown',
  'List',
  'TextField',
  'TextArea',
  'Slider',
  'RelativeDateTime',
  'CrossSheet',
] as const;

/** The one control body of a FilterControl or ParameterControl wrapper, with its id under `idKey`. */
export function controlId(
  wrapper: unknown,
  idKey: 'FilterControlId' | 'ParameterControlId',
): { kind: string; id: string; body: { [key: string]: unknown } } | undefined {
  const record = asRecord(wrapper);
  for (const kind of CONTROL_KINDS) {
    const body = asRecord(record?.[kind]);
    const id = body?.[idKey];
    if (body && typeof id === 'string') return { kind, id, body };
  }
  return undefined;
}

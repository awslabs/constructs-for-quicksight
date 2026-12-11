// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { scopedSheetKeys } from '../../builders/filter-builder';

/**
 * Whether a filter reaches a dashboard, which decides whether its parameters are checked there and whether a default member that it
 * sets is read there. The dashboard builder and every check that follows the same rule call this one predicate, so the checks cannot
 * disagree about which dashboards a filter is on. It decides reach for a pair of range-end parameters and for a parameter-bound Time
 * filter alike: both write a group, and both go through it.
 *
 * The rule is the one that scopes the filter's group, `scopedSheetKeys`, which `filterGroup` reads too: a filter reaches a dashboard when
 * its group is scoped onto some sheet of it. A filter that leaves `sheets` unset is scoped to every sheet, so it reaches every dashboard that
 * has a sheet. A filter that names `sheets` is scoped to the sheets of the dashboard that it names, so it reaches a dashboard when one of
 * the keys it names is a key of that dashboard. The generated overview is a sheet of every dashboard and the group is scoped onto it like
 * any other, so a filter that names only the overview's key reaches the dashboard, and its group reads the dashboard's parameters there.
 * A filter that names `visuals` is the exception: its group is scoped through `resolveSheets`, which leaves the overview out, so naming
 * the overview adds no sheet to it, and a filter that names only the overview reaches no dashboard.
 *
 * A list with no key at all is the one input on which this rule and `buildScopeConfig` differ on purpose: `buildScopeConfig` scopes a
 * filter that leaves `sheets` unset to every sheet whatever the dashboard holds, and a dashboard with no sheet has none for a group to read a
 * parameter on, so no filter reaches it. The generated overview is a sheet of every dashboard the builder reads, so only a caller that
 * passes a list by hand meets it.
 *
 * Controls are another matter: a filter's date pickers and parameter controls never land on the overview (`resolveSheets` leaves it
 * out), so where a control is placed is not decided here, and `controlSheets` is no parameter on purpose.
 *
 * @param sheets the `sheets` of the filter, as given: the keys it names, or undefined when it leaves `sheets` unset.
 * @param dashboardSheets the keys of the sheets the dashboard has, the generated overview's key included.
 * @param visuals the `visuals` of the filter, as given: an empty list names none.
 */
export function pairReachesDashboard(
  sheets: readonly string[] | undefined,
  dashboardSheets: readonly string[],
  visuals?: readonly string[],
): boolean {
  const sheetIds = Object.fromEntries(dashboardSheets.map((key) => [key, key]));
  return scopedSheetKeys(sheets, visuals, sheetIds).length > 0;
}

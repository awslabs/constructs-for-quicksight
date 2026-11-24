# MEAS-14: one id space for filter controls and parameter controls

## Question

Does the service reject a parameter control whose `ParameterControlId` equals a `FilterControlId` on the same dashboard, so that filter and parameter controls share one id space? The rule is `CFQ-CONTROLS-001`, `packages/core/src/rules/controls/CFQ-CONTROLS-001.ts`.

## Request

The operation is `create-dashboard`. The body is kept at `requests/MEAS-14.request.json`, sent with `123456789012` replaced by the sandbox account id: one sheet with a dropdown filter control whose `FilterControlId` is `ctl-1` and a text field parameter control whose `ParameterControlId` is `ctl-1`, laid out in one `SheetControlLayout`. The dashboard reads the prerequisite data set `sandbox`.

## Response

REJECTED, HTTP 400, RequestId `e94ae3d1-eb98-432b-890d-b1bbb6bc7cb8`, InvalidParameterValueException: "Duplicate Sheet Control IDs found : [ctl-1]", with the layout element and the sheet named in the lines after it.

No dashboard was created.

## Date and region

2026-11-03, us-east-1 (the run of 20:51Z to 20:55Z).

## Conclusion

REJECTED: a filter control and a parameter control of one dashboard share one id space, so a repeated id is refused. `CFQ-CONTROLS-001` already refuses it, so no rule changed.

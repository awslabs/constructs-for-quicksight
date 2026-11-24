# MEAS-16: control type per filter kind in a DefaultFilterControlConfiguration

## Question

Which control type does the service accept for each filter kind in a `DefaultFilterControlConfiguration`: category, numeric, numeric range, time, time range and relative date, under `ValidationStrategy` `LENIENT` and then `STRICT`? The dashboard definition builder in `packages/core/src/builders/dataset-definition.ts` documents the pairing and cites this record for its acceptance.

## Request

The operation is `create-dashboard`. The bodies are kept at `requests/MEAS-16.request.json`, one object per letter (a category, b numeric equality, c numeric range, d time equality, e time range, f relative date), each sent with `ValidationStrategy.Mode` `STRICT` as committed and again with `LENIENT`. The account id is written as `123456789012`.

### Cases

The file holds twelve objects. The six letters `a` to `f` carry `Mode` `STRICT`. The six objects `a-lenient` to `f-lenient` repeat the same `Definition` as the letter they are named for and differ from it in exactly three fields: `Mode` is `LENIENT`, and `DashboardId` and `Name` carry a `-lenient` suffix so that the two runs do not collide on `ResourceExistsException`. A hyphenated word after a letter therefore names a variant of one body that changes one request option; the files in `requests/` use a digit after a letter (`a1`) for a control, a body that changes the one thing under test (see the README's "Request files"). Both forms are valid letters in that README, and the reader that checks the request files accepts both.

| Letter    | Filter kind      | Mode    | Dashboard id                  |
| --------- | ---------------- | ------- | ----------------------------- |
| a         | category         | STRICT  | meas-16-category              |
| a-lenient | category         | LENIENT | meas-16-category-lenient      |
| b         | numeric equality | STRICT  | meas-16-numeric               |
| b-lenient | numeric equality | LENIENT | meas-16-numeric-lenient       |
| c         | numeric range    | STRICT  | meas-16-numeric-range         |
| c-lenient | numeric range    | LENIENT | meas-16-numeric-range-lenient |
| d         | time equality    | STRICT  | meas-16-time                  |
| d-lenient | time equality    | LENIENT | meas-16-time-lenient          |
| e         | time range       | STRICT  | meas-16-time-range            |
| e-lenient | time range       | LENIENT | meas-16-time-range-lenient    |
| f         | relative date    | STRICT  | meas-16-relative-date         |
| f-lenient | relative date    | LENIENT | meas-16-relative-date-lenient |

This record has no `a1`-style control: its question is which control type each kind accepts, and the letters differ by kind, not by one variable under test. The Response below names letters; a refusal listed for a letter is the one recorded for that letter and for its `-lenient` variant, since every committed letter and every `LENIENT` variant was refused before the question was reached.

## Response

NOT MEASURED. Every committed letter and every `LENIENT` variant was refused before the service reached the question:

- a, b, c and f: `ValidationException`, HTTP 400, "1 validation error detected: Value 'DefaultFilterControlOptions(defaultDateTimePickerOptions=null, defaultListOptions=null, defaultDropdownOptions=null, defaultTextFieldOptions=null, defaultTextAreaOptions=null, defaultSliderOptions=null, defaultRelativeDateTimeOptions=null, defaultHierarchyList=null, defaultHierarchyDropdown=null)' at 'definition.filterGroups.1.member.filters.1.member.<kind>.defaultFilterControlConfiguration.controlOptions' failed to satisfy constraint: Only 1 member of [...] should be provided for structure DefaultFilterControlOptions". The committed bodies write the control under member names that `DefaultFilterControlOptions` does not have, so the SDK dropped them and the service saw an empty structure.
- d and e: `SerializationException`, HTTP 400, "STRING_VALUE can not be converted to milliseconds since epoch". The JavaScript SDK sends the ISO 8601 timestamp strings of the time filters as strings, which the service refuses.

A second attempt with the member names corrected and the timestamps parsed to dates, in both modes, was refused for all six kinds with "Filter(s) cannot contain the DefaultFilterControlConfiguration attribute". The question is therefore not reachable with the filter shape the committed body uses either.

## Date and region

UNMEASURED. The committed bodies were sent on 2026-11-04 and 2026-11-05 in us-east-1 to a sandbox account and were refused before the question was reached, so this record holds no answer and the index row stays open. No dashboard was created. The re-cut body is recorded as `MEAS-16.r2.md` when it has been sent.

## Conclusion

a. NOT MEASURED: the request was refused before its question was reached.
b. NOT MEASURED: same reason.
c. NOT MEASURED: same reason.
d. NOT MEASURED: same reason.
e. NOT MEASURED: same reason.
f. NOT MEASURED: same reason.

Nothing in this record is an answer about control types. The request body needs a new definition shape before the question can be asked, which is open and is not part of this record.

# MEAS-2: the STRING to DATETIME cast and its Format

## Question

Does the service accept a STRING to DATETIME cast without a Format, with each of three formats sampled from the 40 relational-source formats in the user guide, and does it reject a format outside them? The cast rule is `packages/core/src/dataprep/v2/rules/cast.ts`.

## Request

The operation is `create-data-set`. The bodies are kept at `requests/MEAS-2.request.json`, one object per letter, sent with the `letter` key removed and `123456789012` replaced by the sandbox account id. Each body is a custom SQL table `main` with the columns `s`, `i`, `d`, `t` and `ds`, where `ds` is a STRING holding a sample value (`2026-01-01`, `01/01/2026 00:00:00`, `2026-01-01T00:00:00.000` or `Q1 2026`, each in the format its letter names), and one `CastColumnTypeOperation` of `ds` to `DATETIME`:

a. no `Format`.
b1. `Format` `yyyy-MM-dd`, sample value written in that format.
b2. `Format` `MM/dd/yyyy HH:mm:ss`, sample value written in that format.
b3. `Format` `yyyy-MM-dd'T'HH:mm:ss.SSS`, sample value written in that format.
c. `Format` `QQQ yyyy`, sample value written in that format.

## Response

a. ACCEPTED, HTTP 201, RequestId `78dc7371-7da6-40ce-8aa5-56489ce94571`. OutputColumns: `s`, `i`, `d`, `t` and `ds` DATETIME.
b1. ACCEPTED, HTTP 201, RequestId `f9f671dd-568e-4dae-af80-887bfcd22c5a`. OutputColumns: `ds` DATETIME.
b2. ACCEPTED, HTTP 201, RequestId `1539b4c2-8e11-4aff-bd97-7c210b1dd439`. OutputColumns: `ds` DATETIME.
b3. ACCEPTED, HTTP 201, RequestId `3769bf4e-8e76-46aa-ba54-fd1683bdccea`. OutputColumns: `ds` DATETIME.
c. REJECTED, HTTP 400, RequestId `6d5f8a84-3c01-40b4-a2f4-a8bb3cb2e136`, InvalidParameterValueException: "Unable to process your request while preparing the table view from your schema, calculated columns [ds] are invalid. ErrorType: UNRECOGNIZED_FORMAT".

Every data set was deleted after the describe.

## Date and region

2026-11-03, us-east-1 (the run of 20:51Z to 20:55Z).

## Conclusion

a. ACCEPTED: the Format is optional.
b1, b2, b3. ACCEPTED: the three sampled patterns, quotes in a pattern included.
c. REJECTED: a pattern with a quarter letter (`Q`) is not a date format the service reads.

The cast rule already matched: its date-pattern check admits the letters of the three accepted patterns and refuses `Q`, so no rule changed. This record sampled three of the 40 formats (b1 to b3) and one pattern outside them (c, `QQQ yyyy`); the other 37 formats are not sampled.

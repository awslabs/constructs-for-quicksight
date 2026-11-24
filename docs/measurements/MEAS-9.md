# MEAS-9: which casts the service accepts

## Question

(a) Which of the 16 (from, to) pairs over STRING, INTEGER, DECIMAL and DATETIME does a cast accept, in a `LogicalTableMap` (v2) and in a `CastColumnTypesStep` (v3), the four same-type pairs included? (b) Which sub types does a DECIMAL target take: FIXED and FLOAT, and FIXED on a non-DECIMAL target? (c) Are two casts of one column in one `CastColumnTypesStep` accepted? The rules are `packages/core/src/dataprep/v2/rules/cast.ts` and `packages/core/src/dataprep/v3/rules/cast-column-types.ts`.

## Request

The operation is `create-data-set`. The bodies are kept at `requests/MEAS-9.request.json`, one object per letter and form, sent with the `letter` and `form` keys removed and `123456789012` replaced by the sandbox account id. Each body casts columns of the custom SQL table `main` (columns `s` STRING, `i` INTEGER, `d` DECIMAL, `t` DATETIME):

a-string, a-integer, a-decimal, a-datetime. All four columns cast to STRING, INTEGER, DECIMAL and DATETIME in one body.
b1. `i` to DECIMAL with SubType FIXED. b2. `i` to DECIMAL with SubType FLOAT. b3. a cast to a non-DECIMAL target with SubType FIXED.
c. two casts of the column `i` in one `CastColumnTypesStep` (v3 only).

Letters a and b are sent in both forms. A body that holds several casts gets one message, so the pairs behind the first message are NOT MEASURED individually.

## Response

a-string, v2. ACCEPTED, HTTP 201, RequestId `89d8f871-17fb-4a0c-9317-4ebc83c439a9`. `s`, `i`, `d` and `t` are all STRING.
a-string, v3. REJECTED, HTTP 400, RequestId `8eee9de9-19cd-432b-9828-163635b2bb94`, InvalidDataSetParameterValueException: "Unsupported cast from String to String".
a-integer, v2. REJECTED, HTTP 400, RequestId `6948e7dd-9d7e-4f4f-a805-e1e8d95145ec`, InvalidParameterValueException: "Unable to process your request while preparing the table view from your schema, columnName {t} is invalid. ErrorType: UNSUPPORTED_OPERATION".
a-integer, v3. REJECTED, RequestId `1f60e8e1-d633-4056-9942-18f1f2da0747`: "Unsupported cast from Int to Int".
a-decimal, v2. REJECTED, RequestId `458f94c8-65c0-4ffb-beae-7587eb4392d4`: the same message as a-integer, naming `{t}`.
a-decimal, v3. REJECTED, RequestId `b8de6ef6-a880-41f3-aef9-1338f1b21612`: "Unsupported cast from Decimal to Decimal".
a-datetime, v2. ACCEPTED, HTTP 201, RequestId `c77cfe10-14b2-4ef1-a721-ee838485dbf3`. `s`, `i`, `d` and `t` are all DATETIME.
a-datetime, v3. REJECTED, RequestId `cdba6100-e7b7-47e4-b931-70bc4ef11098`: "Unsupported cast from Int to Date".
b1, v2. ACCEPTED, RequestId `21dd42df-9e48-41fa-8355-7222ce89725b`; `i` is DECIMAL (FIXED).
b1, v3. REJECTED, RequestId `a4967716-3ff0-4b09-8a6f-e6ba8d94bdc2`: "FIXED sub type is not supported".
b2, v2. ACCEPTED, RequestId `fb36117b-dd1a-4a71-bf62-1a92828d6085`; OutputColumns show `i` DECIMAL (FIXED): the FLOAT sub type is not kept.
b2, v3. ACCEPTED, RequestId `f3013a01-cbfb-48ba-aa8d-a8b43bd6462b`; `i` is DECIMAL (FLOAT).
b3, v2. REJECTED, RequestId `f8d2447c-7cab-4837-a9b0-bad9aa91828a`: "Only SPICE dataset's Decimal column can have sub-type."
b3, v3. REJECTED, RequestId `97eaa3a2-6583-49ef-b960-f77d0a107770`: "Only SPICE Decimal column can have sub type".
c, v3. REJECTED, RequestId `6d5ae253-1841-48b5-a449-71a7c00cbf1a`: "Can't cast column with id i because multiple cast type operations are specified on the same column."

Every data set that was created was deleted after the describe.

## Date and region

2026-11-03, us-east-1 (the run of 20:51Z to 20:55Z).

## Conclusion

a, v2. ACCEPTED for every cast to STRING and every cast to DATETIME: the two bodies that cast every column to one of those were accepted, so STRING to STRING, INTEGER to STRING, DECIMAL to STRING, DATETIME to STRING, STRING to DATETIME, INTEGER to DATETIME, DECIMAL to DATETIME and DATETIME to DATETIME are measured. REJECTED for a DATETIME source cast to INTEGER or DECIMAL: both rejections name only the column `{t}`. NOT MEASURED: STRING to INTEGER, STRING to DECIMAL, INTEGER to INTEGER, INTEGER to DECIMAL, DECIMAL to INTEGER and DECIMAL to DECIMAL. The two bodies that held them were rejected with a message that names `{t}` alone, so none of the six was seen accepted or refused on its own. The v2 cast rule has its own table: it accepts the eight measured pairs, refuses the two measured refusals, and keeps the answer of the deployed transforms for the six (accepted for STRING to INTEGER, STRING to DECIMAL, INTEGER to DECIMAL and DECIMAL to INTEGER, refused for the two same-type pairs INTEGER to INTEGER and DECIMAL to DECIMAL, with a message that says NOT MEASURED).
a, v3. REJECTED: the DataPrepConfiguration form refuses a same-type cast by name (String to String, Int to Int, Decimal to Decimal) and an INTEGER to DATETIME cast. Each rejection carries one message, so the other pairs of those bodies are NOT MEASURED in this form and keep the table the rule had: CastLegality lists STRING to INTEGER, DECIMAL and DATETIME, INTEGER to STRING and DECIMAL, DECIMAL to STRING and INTEGER, and DATETIME to STRING.
b1. FIXED on a DECIMAL target is ACCEPTED in v2 and REJECTED in v3; the v3 rule now refuses it with CFQ-DATAPREP-012.
b2. FLOAT on a DECIMAL target is ACCEPTED in both forms; v2 reports the column as FIXED, which the schema does not track.
b3. A sub type on a non-DECIMAL target is REJECTED in both forms. The rule already matched.
c. REJECTED: two casts of one column in one step. The rule already matched; its message now quotes the service.

The tests that pin this are in `packages/core/test/dataprep/measured-v2.test.ts`: "accepts the ten pairs the record measured accepted or leaves undisputed, refuses a DATETIME source to INTEGER or DECIMAL citing the record" and "keeps the earlier answer for the six NOT MEASURED pairs: four accepted, INTEGER to INTEGER and DECIMAL to DECIMAL refused with the label", and in `packages/core/test/dataprep/measured-v3.test.ts`: "refuses a same-type cast and an INTEGER to DATETIME cast, naming the record", "refuses the FIXED sub type on a DECIMAL target with CFQ-DATAPREP-012" and "refuses two casts of one column in one step".

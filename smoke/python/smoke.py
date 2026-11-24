# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: Apache-2.0

"""Build the smoke dashboard through the jsii-generated Python package and write definition.json.

Same dashboard as smoke/typescript/smoke.ts: two sheets, a KPI, a table, a parameter and a
calculated field. Every struct is constructed by keyword, which is the call shape a Python user
writes and the one a reserved-word rename of a struct member would break.
"""

import json
import pathlib
import re
import sys

import cfq_core as qs
from cfq_core import generated as gen

DATASET = "sales"
DATASET_ARN = "arn:aws:quicksight:us-east-1:123456789012:dataset/sales"
SUM = gen.NumericalAggregationFunction(simple_numerical_aggregation=gen.SimpleNumericalAggregationFunction.SUM)
# Catalog builder, rendered, parsed back through the static parser, rendered again (same text).
TOTAL_AMOUNT = qs.Expressions.parse(qs.Fn.sum(qs.Field("amount")).render()).render()
FORMULA_FILE_NAME = "sales-0123456789ab.json"
MISSING_FUNCTION = "nosuchfunction"
EXPECTED_DETAIL = f"Function '{MISSING_FUNCTION}' is not supported"


def check_formula_pattern() -> None:
    """FormulaFile.PATTERN is a regex source string; Python's re must accept it and match the one name."""
    if re.search(qs.FormulaFile.PATTERN, FORMULA_FILE_NAME) is None:
        raise SystemExit(f"FormulaFile.PATTERN {qs.FormulaFile.PATTERN!r} did not match {FORMULA_FILE_NAME}")


def check_brand(resource: object) -> None:
    """The brand test: true for a constructed resource, false for a plain object."""
    if qs.QuickSightResource.is_quick_sight_resource(resource) is not True:
        raise SystemExit("QuickSightResource.is_quick_sight_resource(dashboard) was not true")
    if qs.QuickSightResource.is_quick_sight_resource({}) is not False:
        raise SystemExit("QuickSightResource.is_quick_sight_resource({}) was not false")


def read_error_name() -> dict:
    """Provoke UnknownFunctionError; assert the detail text; record what the jsii runtime exposed of the class name."""
    try:
        qs.FunctionCatalog.spec(MISSING_FUNCTION)
    except Exception as e:  # noqa: BLE001 - the runtime's exception class is what is being read
        text = str(e)
        if EXPECTED_DETAIL not in text:
            raise SystemExit(f"expected the detail {EXPECTED_DETAIL!r} in {text!r}") from e
        exception_type = f"{type(e).__module__}.{type(e).__name__}"
        shown = f"{exception_type} {text}"
        return {
            "language": "python",
            "exceptionType": exception_type,
            "message": text,
            "detailMatched": True,
            "nameSurfaced": "UnknownFunctionError" in shown,
        }
    raise SystemExit(f"FunctionCatalog.spec({MISSING_FUNCTION!r}) did not raise")


DATAPREP_RULE_ID = "CFQ-DATAPREP-005"
# A ProjectOperation whose ProjectedColumns is a string is refused by the data-prep shape guard.
DATAPREP_REFUSED_JSON = {
    "t": {
        "Alias": "t",
        "Source": {"PhysicalTableId": "t"},
        "DataTransforms": [{"ProjectOperation": {"ProjectedColumns": "ab"}}],
    },
}


def read_dataprep_catch() -> dict:
    """Provoke DataPrepStepError and record whether the thrown error is catchable as the exported class.

    The first arm catches the exported class, the outer arm catches whatever the jsii runtime raised instead.
    Python evaluates the class named by an except arm only when an exception reaches it, and raises TypeError
    when that object does not derive from BaseException, so the typed arm runs only when the exported class
    is an exception class. The run fails only when nothing is raised or the rule id is missing from the
    message; which arm caught is recorded, not asserted.
    """
    exported = qs.DataPrepStepError
    derives_from_exception = isinstance(exported, type) and issubclass(exported, BaseException)
    if derives_from_exception:
        try:
            qs.DataPrepV2.from_json(DATAPREP_REFUSED_JSON)
        except qs.DataPrepStepError as e:
            return _catch_reading(e, caught=True, derives_from_exception=True)
        except Exception as e:  # noqa: BLE001 - the runtime's exception class is what is being read
            return _catch_reading(e, caught=False, derives_from_exception=True)
    else:
        try:
            qs.DataPrepV2.from_json(DATAPREP_REFUSED_JSON)
        except Exception as e:  # noqa: BLE001 - the runtime's exception class is what is being read
            return _catch_reading(e, caught=False, derives_from_exception=False)
    raise SystemExit("DataPrepV2.from_json did not raise for a ProjectedColumns string")


def _catch_reading(e: BaseException, *, caught: bool, derives_from_exception: bool) -> dict:
    return {
        "caught": caught,
        "exportedClassDerivesFromException": derives_from_exception,
        "exceptionType": f"{type(e).__module__}.{type(e).__name__}",
        "ruleIdReadable": DATAPREP_RULE_ID in str(e),
        "stepIndexReadable": getattr(e, "step_index", None) is not None,
    }


def column(name: str) -> gen.ColumnIdentifier:
    return gen.ColumnIdentifier(data_set_identifier=DATASET, column_name=name)


def definition() -> gen.DashboardVersionDefinition:
    return gen.DashboardVersionDefinition(
        data_set_identifier_declarations=[
            gen.DataSetIdentifierDeclaration(identifier=DATASET, data_set_arn=DATASET_ARN),
        ],
        parameter_declarations=[
            gen.ParameterDeclaration(
                string_parameter_declaration=gen.StringParameterDeclaration(
                    name="Region",
                    parameter_value_type=gen.ParameterValueType.SINGLE_VALUED,
                    default_values=gen.StringDefaultValues(static_values=["ALL"]),
                ),
            ),
        ],
        calculated_fields=[
            gen.CalculatedField(
                data_set_identifier=DATASET,
                name="TotalAmount",
                expression=TOTAL_AMOUNT,
            ),
        ],
        sheets=[
            gen.SheetDefinition(
                sheet_id="overview",
                name="Overview",
                visuals=[
                    gen.Visual(
                        kpi_visual=gen.KPIVisual(
                            visual_id="kpi-total",
                            chart_configuration=gen.KPIConfiguration(
                                field_wells=gen.KPIFieldWells(
                                    values=[
                                        gen.MeasureField(
                                            numerical_measure_field=gen.NumericalMeasureField(
                                                field_id="kpi-total-amount",
                                                column=column("amount"),
                                                aggregation_function=SUM,
                                            ),
                                        ),
                                    ],
                                ),
                            ),
                        ),
                    ),
                ],
            ),
            gen.SheetDefinition(
                sheet_id="detail",
                name="Detail ﬁll 📦",
                visuals=[
                    gen.Visual(
                        table_visual=gen.TableVisual(
                            visual_id="table-by-region",
                            chart_configuration=gen.TableConfiguration(
                                field_wells=gen.TableFieldWells(
                                    table_aggregated_field_wells=gen.TableAggregatedFieldWells(
                                        group_by=[
                                            gen.DimensionField(
                                                categorical_dimension_field=gen.CategoricalDimensionField(
                                                    field_id="table-region",
                                                    column=column("region"),
                                                ),
                                            ),
                                        ],
                                        values=[
                                            gen.MeasureField(
                                                numerical_measure_field=gen.NumericalMeasureField(
                                                    field_id="table-amount",
                                                    column=column("amount"),
                                                    aggregation_function=SUM,
                                                ),
                                            ),
                                        ],
                                    ),
                                ),
                            ),
                        ),
                    ),
                ],
            ),
        ],
    )


def main(out_path: str) -> None:
    # Remove what an earlier run left, then run every check including the error probe, then write. A failed run
    # leaves no output at all, so seed-golden and the comparator never read a stale pair.
    out = pathlib.Path(out_path)
    error_path = out.parent / "error-name.json"
    out.unlink(missing_ok=True)
    error_path.unlink(missing_ok=True)
    check_formula_pattern()
    app = qs.QuickSightApp(aws_account_id="123456789012", region="us-east-1")
    dashboard = qs.Dashboard(app, "Smoke", resource_id="cfq-smoke", name="cfq smoke", definition=definition())
    check_brand(dashboard)
    body = dashboard.to_definition()
    if not isinstance(body, dict):
        raise SystemExit(f"to_definition() returned {type(body).__name__}, expected dict")
    reading = read_error_name()
    catch = read_dataprep_catch()
    if not catch["ruleIdReadable"]:
        raise SystemExit(f"the dataprep error did not carry {DATAPREP_RULE_ID}: {catch}")
    reading["dataPrepStepErrorCatch"] = catch
    error_name = json.dumps(reading, indent=2, ensure_ascii=False) + "\n"
    out.parent.mkdir(parents=True, exist_ok=True)
    # ensure_ascii=False: the comparator holds every language to raw UTF-8 for the sheet name's ligature and emoji;
    # json.dumps's default would write them as \u escapes and fail the byte check.
    out.write_text(json.dumps(body, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    error_path.write_text(error_name, encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "out/python/definition.json")

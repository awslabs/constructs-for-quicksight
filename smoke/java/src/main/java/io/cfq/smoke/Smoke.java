// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

package io.cfq.smoke;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;
import software.amazon.constructsforquicksight.core.Dashboard;
import software.amazon.constructsforquicksight.core.Expressions;
import software.amazon.constructsforquicksight.core.Field;
import software.amazon.constructsforquicksight.core.Fn;
import software.amazon.constructsforquicksight.core.FormulaFile;
import software.amazon.constructsforquicksight.core.FunctionCatalog;
import software.amazon.constructsforquicksight.core.QuickSightApp;
import software.amazon.constructsforquicksight.core.QuickSightResource;
import software.amazon.constructsforquicksight.core.generated.CalculatedField;
import software.amazon.constructsforquicksight.core.generated.CategoricalDimensionField;
import software.amazon.constructsforquicksight.core.generated.ColumnIdentifier;
import software.amazon.constructsforquicksight.core.generated.DashboardVersionDefinition;
import software.amazon.constructsforquicksight.core.generated.DataSetIdentifierDeclaration;
import software.amazon.constructsforquicksight.core.generated.DimensionField;
import software.amazon.constructsforquicksight.core.generated.KPIConfiguration;
import software.amazon.constructsforquicksight.core.generated.KPIFieldWells;
import software.amazon.constructsforquicksight.core.generated.KPIVisual;
import software.amazon.constructsforquicksight.core.generated.MeasureField;
import software.amazon.constructsforquicksight.core.generated.NumericalAggregationFunction;
import software.amazon.constructsforquicksight.core.generated.NumericalMeasureField;
import software.amazon.constructsforquicksight.core.generated.ParameterDeclaration;
import software.amazon.constructsforquicksight.core.generated.ParameterValueType;
import software.amazon.constructsforquicksight.core.generated.SheetDefinition;
import software.amazon.constructsforquicksight.core.generated.SimpleNumericalAggregationFunction;
import software.amazon.constructsforquicksight.core.generated.StringDefaultValues;
import software.amazon.constructsforquicksight.core.generated.StringParameterDeclaration;
import software.amazon.constructsforquicksight.core.generated.TableAggregatedFieldWells;
import software.amazon.constructsforquicksight.core.generated.TableConfiguration;
import software.amazon.constructsforquicksight.core.generated.TableFieldWells;
import software.amazon.constructsforquicksight.core.generated.TableVisual;
import software.amazon.constructsforquicksight.core.generated.Visual;

/** The smoke dashboard through the jsii-generated Java package; same shape as smoke/typescript/smoke.ts. */
public final class Smoke {
  private static final String DATASET = "sales";
  private static final String DATASET_ARN = "arn:aws:quicksight:us-east-1:123456789012:dataset/sales";
  private static final NumericalAggregationFunction SUM = NumericalAggregationFunction.builder()
      .simpleNumericalAggregation(SimpleNumericalAggregationFunction.SUM).build();
  // Catalog builder, rendered, parsed back through the static parser, rendered again (same text).
  private static final String TOTAL_AMOUNT = Expressions.parse(Fn.sum(new Field("amount")).render()).render();
  private static final String FORMULA_FILE_NAME = "sales-0123456789ab.json";
  private static final String MISSING_FUNCTION = "nosuchfunction";
  private static final String EXPECTED_DETAIL = "Function '" + MISSING_FUNCTION + "' is not supported";

  private Smoke() {}

  /** FormulaFile.PATTERN is a regex source string; java.util.regex must accept it and match the one name. */
  private static void checkFormulaPattern() {
    if (!Pattern.compile(FormulaFile.PATTERN).matcher(FORMULA_FILE_NAME).find()) {
      throw new IllegalStateException("FormulaFile.PATTERN " + FormulaFile.PATTERN + " did not match " + FORMULA_FILE_NAME);
    }
  }

  /** The brand test: true for a constructed resource, false for a plain object; the other programs ask the same two questions. */
  private static void checkBrand(Object resource) {
    if (!QuickSightResource.isQuickSightResource(resource)) {
      throw new IllegalStateException("QuickSightResource.isQuickSightResource(dashboard) was not true");
    }
    if (QuickSightResource.isQuickSightResource(Map.of())) {
      throw new IllegalStateException("QuickSightResource.isQuickSightResource(an empty map) was not false");
    }
  }

  /** Provokes UnknownFunctionError; asserts the detail text; records what the jsii runtime exposed of the class name. */
  private static Map<String, Object> readErrorName() {
    try {
      FunctionCatalog.spec(MISSING_FUNCTION);
    } catch (RuntimeException e) {
      String text = String.valueOf(e.getMessage());
      if (!text.contains(EXPECTED_DETAIL)) {
        throw new IllegalStateException("expected the detail " + EXPECTED_DETAIL + " in: " + text, e);
      }
      Map<String, Object> reading = new LinkedHashMap<>();
      reading.put("language", "java");
      reading.put("exceptionType", e.getClass().getName());
      reading.put("message", text);
      reading.put("detailMatched", true);
      reading.put("nameSurfaced", (e.getClass().getName() + " " + text).contains("UnknownFunctionError"));
      return reading;
    }
    throw new IllegalStateException("FunctionCatalog.spec(" + MISSING_FUNCTION + ") did not throw");
  }

  private static ColumnIdentifier column(String name) {
    return ColumnIdentifier.builder().dataSetIdentifier(DATASET).columnName(name).build();
  }

  private static MeasureField sumOf(String fieldId, String columnName) {
    return MeasureField.builder().numericalMeasureField(NumericalMeasureField.builder()
        .fieldId(fieldId).column(column(columnName)).aggregationFunction(SUM).build()).build();
  }

  static DashboardVersionDefinition definition() {
    Visual kpi = Visual.builder().kpiVisual(KPIVisual.builder()
        .visualId("kpi-total")
        .chartConfiguration(KPIConfiguration.builder()
            .fieldWells(KPIFieldWells.builder().values(List.of(sumOf("kpi-total-amount", "amount"))).build())
            .build())
        .build()).build();
    Visual table = Visual.builder().tableVisual(TableVisual.builder()
        .visualId("table-by-region")
        .chartConfiguration(TableConfiguration.builder()
            .fieldWells(TableFieldWells.builder()
                .tableAggregatedFieldWells(TableAggregatedFieldWells.builder()
                    .groupBy(List.of(DimensionField.builder()
                        .categoricalDimensionField(CategoricalDimensionField.builder()
                            .fieldId("table-region").column(column("region")).build())
                        .build()))
                    .values(List.of(sumOf("table-amount", "amount")))
                    .build())
                .build())
            .build())
        .build()).build();
    return DashboardVersionDefinition.builder()
        .dataSetIdentifierDeclarations(List.of(
            DataSetIdentifierDeclaration.builder().identifier(DATASET).dataSetArn(DATASET_ARN).build()))
        .parameterDeclarations(List.of(ParameterDeclaration.builder()
            .stringParameterDeclaration(StringParameterDeclaration.builder()
                .name("Region")
                .parameterValueType(ParameterValueType.SINGLE_VALUED)
                .defaultValues(StringDefaultValues.builder().staticValues(List.of("ALL")).build())
                .build())
            .build()))
        .calculatedFields(List.of(CalculatedField.builder()
            .dataSetIdentifier(DATASET).name("TotalAmount")
            .expression(TOTAL_AMOUNT).build()))
        .sheets(List.of(
            SheetDefinition.builder().sheetId("overview").name("Overview").visuals(List.of(kpi)).build(),
            SheetDefinition.builder().sheetId("detail").name("Detail ﬁll 📦").visuals(List.of(table)).build()))
        .build();
  }

  public static void main(String[] args) throws Exception {
    checkFormulaPattern();
    Path out = Path.of(args.length > 0 ? args[0] : "out/java/definition.json");
    Path errorPath = out.resolveSibling("error-name.json");
    // Stale outputs go first, so a failed run leaves nothing behind for the comparator to read.
    Files.deleteIfExists(out);
    Files.deleteIfExists(errorPath);
    QuickSightApp app = QuickSightApp.Builder.create().awsAccountId("123456789012").region("us-east-1").build();
    Dashboard dashboard = Dashboard.Builder.create(app, "Smoke")
        .resourceId("cfq-smoke").name("cfq smoke").definition(definition()).build();
    checkBrand(dashboard);
    Map<String, Object> body = dashboard.toDefinition();
    ObjectMapper mapper = new ObjectMapper();
    String json = mapper.writerWithDefaultPrettyPrinter().writeValueAsString(body);
    // The error probe runs before anything is written.
    String reading = mapper.writerWithDefaultPrettyPrinter().writeValueAsString(readErrorName());
    Files.createDirectories(out.getParent());
    Files.writeString(out, json + "\n", StandardCharsets.UTF_8);
    Files.writeString(errorPath, reading + "\n", StandardCharsets.UTF_8);
  }
}

// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

// The smoke dashboard through the jsii-generated Go package; same shape as smoke/typescript/smoke.ts.
// A generated identifier that collides after pacmak's New*/Type_Member transformation fails this build.
package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/aws/jsii-runtime-go"
	"github.com/awslabs/constructs-for-quicksight-go/cfqcore"
	"github.com/awslabs/constructs-for-quicksight-go/cfqcore/generated"
)

const dataset = "sales"
const datasetArn = "arn:aws:quicksight:us-east-1:123456789012:dataset/sales"
const formulaFileName = "sales-0123456789ab.json"
const missingFunction = "nosuchfunction"
const expectedDetail = "Function '" + missingFunction + "' is not supported"

// FormulaFile.PATTERN is a regex source string; Go's regexp (RE2) must accept it and match the one name.
func checkFormulaPattern() {
	pattern := *cfqcore.FormulaFile_PATTERN()
	if !regexp.MustCompile(pattern).MatchString(formulaFileName) {
		fmt.Fprintf(os.Stderr, "FormulaFile.PATTERN %s did not match %s\n", pattern, formulaFileName)
		os.Exit(1)
	}
}

// Provokes UnknownFunctionError (a panic in the Go runtime); asserts the detail text; records what the
// recovered value exposed of the class name.
func readErrorName() (reading map[string]interface{}) {
	defer func() {
		r := recover()
		if r == nil {
			fmt.Fprintf(os.Stderr, "FunctionCatalog_Spec(%q) did not panic\n", missingFunction)
			os.Exit(1)
		}
		text := fmt.Sprint(r)
		if !strings.Contains(text, expectedDetail) {
			fmt.Fprintf(os.Stderr, "expected the detail %q in: %s\n", expectedDetail, text)
			os.Exit(1)
		}
		typeName := fmt.Sprintf("%T", r)
		reading = map[string]interface{}{
			"language":      "go",
			"exceptionType": typeName,
			"message":       text,
			"detailMatched": true,
			"nameSurfaced":  strings.Contains(typeName+" "+text, "UnknownFunctionError"),
		}
	}()
	cfqcore.FunctionCatalog_Spec(jsii.String(missingFunction), nil)
	return nil
}

func column(name string) *generated.ColumnIdentifier {
	return &generated.ColumnIdentifier{DataSetIdentifier: jsii.String(dataset), ColumnName: jsii.String(name)}
}

func sumOf(fieldID, columnName string) *generated.MeasureField {
	return &generated.MeasureField{
		NumericalMeasureField: &generated.NumericalMeasureField{
			FieldId: jsii.String(fieldID),
			Column:  column(columnName),
			AggregationFunction: &generated.NumericalAggregationFunction{
				SimpleNumericalAggregation: generated.SimpleNumericalAggregationFunction_SUM,
			},
		},
	}
}

// Catalog builder, rendered, parsed back through the static parser, rendered again (same text).
func totalAmount() *string {
	return cfqcore.Expressions_Parse(cfqcore.Fn_Sum(cfqcore.NewField(jsii.String("amount")), nil).Render()).Render()
}

func definition() *generated.DashboardVersionDefinition {
	kpi := &generated.Visual{KpiVisual: &generated.KPIVisual{
		VisualId: jsii.String("kpi-total"),
		ChartConfiguration: &generated.KPIConfiguration{
			FieldWells: &generated.KPIFieldWells{Values: &[]*generated.MeasureField{sumOf("kpi-total-amount", "amount")}},
		},
	}}
	table := &generated.Visual{TableVisual: &generated.TableVisual{
		VisualId: jsii.String("table-by-region"),
		ChartConfiguration: &generated.TableConfiguration{
			FieldWells: &generated.TableFieldWells{
				TableAggregatedFieldWells: &generated.TableAggregatedFieldWells{
					GroupBy: &[]*generated.DimensionField{{
						CategoricalDimensionField: &generated.CategoricalDimensionField{
							FieldId: jsii.String("table-region"),
							Column:  column("region"),
						},
					}},
					Values: &[]*generated.MeasureField{sumOf("table-amount", "amount")},
				},
			},
		},
	}}
	return &generated.DashboardVersionDefinition{
		DataSetIdentifierDeclarations: &[]*generated.DataSetIdentifierDeclaration{{
			Identifier: jsii.String(dataset), DataSetArn: jsii.String(datasetArn),
		}},
		ParameterDeclarations: &[]*generated.ParameterDeclaration{{
			StringParameterDeclaration: &generated.StringParameterDeclaration{
				Name:               jsii.String("Region"),
				ParameterValueType: generated.ParameterValueType_SINGLE_VALUED,
				DefaultValues:      &generated.StringDefaultValues{StaticValues: jsii.Strings("ALL")},
			},
		}},
		CalculatedFields: &[]*generated.CalculatedField{{
			DataSetIdentifier: jsii.String(dataset),
			Name:              jsii.String("TotalAmount"),
			Expression:        totalAmount(),
		}},
		Sheets: &[]*generated.SheetDefinition{
			{SheetId: jsii.String("overview"), Name: jsii.String("Overview"), Visuals: &[]*generated.Visual{kpi}},
			{SheetId: jsii.String("detail"), Name: jsii.String("Detail ﬁll 📦"), Visuals: &[]*generated.Visual{table}},
		},
	}
}

// removeStale deletes an output left by an earlier run; a missing file is fine.
func removeStale(path string) {
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func main() {
	defer jsii.Close()
	out := "out/go/definition.json"
	if len(os.Args) > 1 {
		out = os.Args[1]
	}
	errorPath := filepath.Join(filepath.Dir(out), "error-name.json")
	// A failed run leaves no output, not even a previous run's: remove both first.
	removeStale(out)
	removeStale(errorPath)
	checkFormulaPattern()
	app := cfqcore.NewQuickSightApp(&cfqcore.QuickSightAppProps{
		AwsAccountId: jsii.String("123456789012"),
		Region:       jsii.String("us-east-1"),
	})
	dashboard := cfqcore.NewDashboard(app, jsii.String("Smoke"), &cfqcore.DashboardProps{
		ResourceId: jsii.String("cfq-smoke"),
		Name:       jsii.String("cfq smoke"),
		Definition: definition(),
	})
	// The brand test: true for a constructed resource, false for a plain object.
	if !*cfqcore.QuickSightResource_IsQuickSightResource(dashboard) {
		fmt.Fprintln(os.Stderr, "QuickSightResource_IsQuickSightResource(dashboard) was not true")
		os.Exit(1)
	}
	if *cfqcore.QuickSightResource_IsQuickSightResource(map[string]interface{}{}) {
		fmt.Fprintln(os.Stderr, "QuickSightResource_IsQuickSightResource(an empty map) was not false")
		os.Exit(1)
	}
	body := dashboard.ToDefinition()
	if body == nil {
		fmt.Fprintln(os.Stderr, "ToDefinition() returned nil")
		os.Exit(1)
	}
	data, err := json.MarshalIndent(*body, "", "  ")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	reading, err := json.MarshalIndent(readErrorName(), "", "  ")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	// Everything is computed; only now touch the outputs.
	if err := os.MkdirAll(filepath.Dir(out), 0o755); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	if err := os.WriteFile(out, append(data, '\n'), 0o644); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	if err := os.WriteFile(errorPath, append(reading, '\n'), 0o644); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

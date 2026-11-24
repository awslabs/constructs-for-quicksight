// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

using System.Text.RegularExpressions;
using Cfq.Core;
using Cfq.Core.Generated;
using Newtonsoft.Json;

// The smoke dashboard through the jsii-generated .NET package; same shape as smoke/typescript/smoke.ts.
// Every struct is a concrete class set by object initializer; a property named like its enclosing type
// (CS0542) or a case-collapsed enum member fails this compile. The generated structs come from the
// Cfq.Core.Generated namespace (the jsii submodule), the hand-written classes from Cfq.Core.
const string Dataset = "sales";
const string DatasetArn = "arn:aws:quicksight:us-east-1:123456789012:dataset/sales";
const string FormulaFileName = "sales-0123456789ab.json";
const string MissingFunction = "nosuchfunction";
const string ExpectedDetail = "Function '" + MissingFunction + "' is not supported";
var sum = new NumericalAggregationFunction { SimpleNumericalAggregation = SimpleNumericalAggregationFunction.SUM };
// Catalog builder, rendered, parsed back through the static parser, rendered again (same text).
var totalAmount = Expressions.Parse(Fn.Sum(new Field("amount")).Render()).Render();

// FormulaFile.PATTERN is a regex source string; System.Text.RegularExpressions must accept it and match the one name.
if (!Regex.IsMatch(FormulaFileName, FormulaFile.PATTERN))
{
    throw new InvalidOperationException($"FormulaFile.PATTERN {FormulaFile.PATTERN} did not match {FormulaFileName}");
}

// Provokes UnknownFunctionError; asserts the detail text; records what the jsii runtime exposed of the class name.
IDictionary<string, object> ReadErrorName()
{
    try
    {
        FunctionCatalog.Spec(MissingFunction);
    }
    catch (Exception e)
    {
        if (!e.Message.Contains(ExpectedDetail))
        {
            throw new InvalidOperationException($"expected the detail {ExpectedDetail} in: {e.Message}", e);
        }
        var typeName = e.GetType().FullName ?? e.GetType().Name;
        return new Dictionary<string, object>
        {
            ["language"] = "dotnet",
            ["exceptionType"] = typeName,
            ["message"] = e.Message,
            ["detailMatched"] = true,
            ["nameSurfaced"] = (typeName + " " + e.Message).Contains("UnknownFunctionError"),
        };
    }
    throw new InvalidOperationException($"FunctionCatalog.Spec({MissingFunction}) did not throw");
}

ColumnIdentifier Column(string name) => new ColumnIdentifier { DataSetIdentifier = Dataset, ColumnName = name };

MeasureField SumOf(string fieldId, string columnName) => new MeasureField
{
    NumericalMeasureField = new NumericalMeasureField
    {
        FieldId = fieldId,
        Column = Column(columnName),
        AggregationFunction = sum,
    },
};

var definition = new DashboardVersionDefinition
{
    DataSetIdentifierDeclarations = new IDataSetIdentifierDeclaration[]
    {
        new DataSetIdentifierDeclaration { Identifier = Dataset, DataSetArn = DatasetArn },
    },
    ParameterDeclarations = new IParameterDeclaration[]
    {
        new ParameterDeclaration
        {
            StringParameterDeclaration = new StringParameterDeclaration
            {
                Name = "Region",
                ParameterValueType = ParameterValueType.SINGLE_VALUED,
                DefaultValues = new StringDefaultValues { StaticValues = new[] { "ALL" } },
            },
        },
    },
    CalculatedFields = new ICalculatedField[]
    {
        new CalculatedField
        {
            DataSetIdentifier = Dataset,
            Name = "TotalAmount",
            Expression = totalAmount,
        },
    },
    Sheets = new ISheetDefinition[]
    {
        new SheetDefinition
        {
            SheetId = "overview",
            Name = "Overview",
            Visuals = new Cfq.Core.Generated.IVisual[]
            {
                new Visual
                {
                    KpiVisual = new KPIVisual
                    {
                        VisualId = "kpi-total",
                        ChartConfiguration = new KPIConfiguration
                        {
                            FieldWells = new KPIFieldWells { Values = new IMeasureField[] { SumOf("kpi-total-amount", "amount") } },
                        },
                    },
                },
            },
        },
        new SheetDefinition
        {
            SheetId = "detail",
            Name = "Detail ﬁll 📦",
            Visuals = new Cfq.Core.Generated.IVisual[]
            {
                new Visual
                {
                    TableVisual = new TableVisual
                    {
                        VisualId = "table-by-region",
                        ChartConfiguration = new TableConfiguration
                        {
                            FieldWells = new TableFieldWells
                            {
                                TableAggregatedFieldWells = new TableAggregatedFieldWells
                                {
                                    GroupBy = new IDimensionField[]
                                    {
                                        new DimensionField
                                        {
                                            CategoricalDimensionField = new CategoricalDimensionField
                                            {
                                                FieldId = "table-region",
                                                Column = Column("region"),
                                            },
                                        },
                                    },
                                    Values = new IMeasureField[] { SumOf("table-amount", "amount") },
                                },
                            },
                        },
                    },
                },
            },
        },
    },
};

var outPath = args.Length > 0 ? args[0] : "out/dotnet/definition.json";
var outDir = Path.GetDirectoryName(Path.GetFullPath(outPath))!;
var errorPath = Path.Combine(outDir, "error-name.json");
// The directory exists before the removals: File.Delete throws when the parent directory is missing, as on a fresh checkout.
Directory.CreateDirectory(outDir);
// Stale outputs go first, so a failed run leaves nothing behind for the comparator to read.
File.Delete(outPath);
File.Delete(errorPath);
var app = new QuickSightApp(new QuickSightAppProps { AwsAccountId = "123456789012", Region = "us-east-1" });
var dashboard = new Dashboard(app, "Smoke", new DashboardProps { ResourceId = "cfq-smoke", Name = "cfq smoke", Definition = definition });
// The brand test: true for a constructed resource, false for a plain object.
if (!QuickSightResource.IsQuickSightResource(dashboard))
{
    throw new InvalidOperationException("QuickSightResource.IsQuickSightResource(dashboard) was not true");
}
if (QuickSightResource.IsQuickSightResource(new Dictionary<string, object>()))
{
    throw new InvalidOperationException("QuickSightResource.IsQuickSightResource(an empty dictionary) was not false");
}
IDictionary<string, object> body = dashboard.ToDefinition();
var definitionText = JsonConvert.SerializeObject(body, Formatting.Indented) + "\n";
// The error probe runs before anything is written.
var errorText = JsonConvert.SerializeObject(ReadErrorName(), Formatting.Indented) + "\n";
File.WriteAllText(outPath, definitionText);
File.WriteAllText(errorPath, errorText);

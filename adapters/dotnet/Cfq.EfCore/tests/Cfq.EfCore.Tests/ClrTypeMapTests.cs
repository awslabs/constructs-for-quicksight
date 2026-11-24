// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

using Cfq.Core;
using Xunit;

namespace Cfq.EfCore.Tests;

public class ClrTypeMapTests
{
    private enum Color { Green, Blue }

    // Every integer narrower than 64 bits, signed or not, fits QuickSight's signed 64-bit INTEGER; ulong
    // does not (values >= 2^63 overflow it) and is in the refused list below (rule for every adapter).
    [Theory]
    [InlineData(typeof(int))]
    [InlineData(typeof(long))]
    [InlineData(typeof(short))]
    [InlineData(typeof(byte))]
    [InlineData(typeof(sbyte))]
    [InlineData(typeof(uint))]
    [InlineData(typeof(ushort))]
    [InlineData(typeof(int?))]
    [InlineData(typeof(uint?))]
    public void IntegralTypesMapToInteger(Type t) => Assert.Equal(QsType.INTEGER, ClrTypeMap.Map(t));

    [Theory]
    [InlineData(typeof(decimal))]
    [InlineData(typeof(double))]
    [InlineData(typeof(float))]
    [InlineData(typeof(double?))]
    public void FractionalTypesMapToDecimal(Type t) => Assert.Equal(QsType.DECIMAL, ClrTypeMap.Map(t));

    [Fact]
    public void StringMapsToString() => Assert.Equal(QsType.STRING, ClrTypeMap.Map(typeof(string)));

    [Theory]
    [InlineData(typeof(bool))]
    [InlineData(typeof(bool?))]
    public void BoolMapsToBoolean(Type t) => Assert.Equal(QsType.BOOLEAN, ClrTypeMap.Map(t));

    [Theory]
    [InlineData(typeof(DateTime))]
    [InlineData(typeof(DateTimeOffset))]
    [InlineData(typeof(DateOnly))]
    [InlineData(typeof(DateTime?))]
    public void TemporalTypesMapToDatetime(Type t) => Assert.Equal(QsType.DATETIME, ClrTypeMap.Map(t));

    // A type the provider itself maps to a JSON column is JSON; JSON spelled as text on a string stays STRING.
    [Theory]
    [InlineData(typeof(System.Text.Json.JsonDocument))]
    [InlineData(typeof(System.Text.Json.JsonElement))]
    [InlineData(typeof(System.Text.Json.JsonElement?))]
    public void JsonTypesMapToJson(Type t) => Assert.Equal(QsType.JSON, ClrTypeMap.Map(t));

    [Fact]
    public void GuidMapsToString()
    {
        // The one documented exception to "no adapter guesses STRING".
        Assert.Equal(QsType.STRING, ClrTypeMap.Map(typeof(Guid)));
        Assert.Equal(QsType.STRING, ClrTypeMap.Map(typeof(Guid?)));
    }

    [Theory]
    [InlineData(typeof(byte[]))]
    [InlineData(typeof(char))]
    [InlineData(typeof(ulong))]    // unsigned 64-bit: overflows the signed 64-bit INTEGER
    [InlineData(typeof(ulong?))]
    [InlineData(typeof(TimeOnly))]  // time of day: refused, QuickSight has no time-of-day type
    [InlineData(typeof(TimeSpan))]  // stored as time by the SQL Server provider: the same rule
    [InlineData(typeof(object))]
    [InlineData(typeof(Color))]
    public void UnmappedTypesAreNull(Type t) => Assert.Null(ClrTypeMap.Map(t));

    [Fact]
    public void RefusalMessageNamesTableColumnAndSourceType()
    {
        var e = new UnmappedColumnTypeException("attachments", "content", "System.Byte[]");
        Assert.Equal(
            "unmapped column type: table \"attachments\", column \"content\", source type \"System.Byte[]\"",
            e.Message);
        Assert.Equal("attachments", e.Table);
        Assert.Equal("content", e.Column);
        Assert.Equal("System.Byte[]", e.SourceType);
    }
}

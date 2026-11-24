// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

namespace Cfq.EfCore;

/// <summary>
/// Thrown when a property's store type has no QuickSight counterpart. The adapter never maps such a
/// column to STRING on the caller's behalf; the caller supplies the type through the overrides
/// dictionary or removes the property from the model it hands over.
/// </summary>
public sealed class UnmappedColumnTypeException : Exception
{
    public string Table { get; }
    public string Column { get; }
    public string SourceType { get; }

    public UnmappedColumnTypeException(string table, string column, string sourceType)
        : base($"unmapped column type: table \"{table}\", column \"{column}\", source type \"{sourceType}\"")
    {
        Table = table;
        Column = column;
        SourceType = sourceType;
    }
}

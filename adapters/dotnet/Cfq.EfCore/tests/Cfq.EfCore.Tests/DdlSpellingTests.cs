// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

using Xunit;

namespace Cfq.EfCore.Tests;

public class DdlSpellingTests
{
    // The anchored word-prefix rule: argument lists stripped, the words up to the first stop word
    // read whole and case-insensitively, the FIRST word deciding. The first three cases are spellings a
    // whole-text match would have admitted into INTEGER or DATETIME; the TIMESTAMP, ZEROFILL and CONSTRAINT
    // cases are ones a whole-sequence match mapped by luck of the word test or let FAIL OPEN; the SERIAL cases
    // read the Serial family (the word's verdict is the provider hint's, in StoreType); the INT8 and int64
    // cases are the adapter's own 64-bit first words beside bigint; the rest are the plain
    // spellings and the whole-word rule (timestamp is not time, uuid_text is not uuid, serial_number is not
    // serial). The expected family travels as its NAME (nameof) and the assertion compares ToString():
    // DdlFamily is internal, and a public theory with an internal parameter type is CS0051.
    [Theory]
    [InlineData("BIGINT UNSIGNED NOT NULL", nameof(CfqEfCore.DdlFamily.Unsigned64))]
    [InlineData("bigint(20) unsigned", nameof(CfqEfCore.DdlFamily.Unsigned64))]
    [InlineData("time(6) with time zone", nameof(CfqEfCore.DdlFamily.TimeOfDay))]
    [InlineData("TIMESTAMP WITH TIME ZONE", nameof(CfqEfCore.DdlFamily.None))]
    [InlineData("BIGINT UNSIGNED ZEROFILL", nameof(CfqEfCore.DdlFamily.Unsigned64))]
    [InlineData("bigint(20) unsigned CONSTRAINT pk PRIMARY KEY", nameof(CfqEfCore.DdlFamily.Unsigned64))]
    [InlineData("SERIAL", nameof(CfqEfCore.DdlFamily.Serial))]
    [InlineData("serial NOT NULL AUTO_INCREMENT UNIQUE", nameof(CfqEfCore.DdlFamily.Serial))]
    [InlineData("serial_number", nameof(CfqEfCore.DdlFamily.None))]
    [InlineData("INT8 UNSIGNED", nameof(CfqEfCore.DdlFamily.Unsigned64))]
    [InlineData("int64 unsigned", nameof(CfqEfCore.DdlFamily.Unsigned64))]
    [InlineData("int8", nameof(CfqEfCore.DdlFamily.None))] // a signed 64-bit spelling alone: the CLR type decides
    [InlineData("time(7)", nameof(CfqEfCore.DdlFamily.TimeOfDay))]
    [InlineData("TIME", nameof(CfqEfCore.DdlFamily.TimeOfDay))]
    [InlineData("timetz", nameof(CfqEfCore.DdlFamily.TimeOfDay))]
    [InlineData("  Time   Without  Time Zone ", nameof(CfqEfCore.DdlFamily.TimeOfDay))]
    [InlineData("bigint unsigned", nameof(CfqEfCore.DdlFamily.Unsigned64))]
    [InlineData("BIGINT ZEROFILL", nameof(CfqEfCore.DdlFamily.Unsigned64))]
    [InlineData("bigint NOT NULL unsigned", nameof(CfqEfCore.DdlFamily.None))] // unsigned after the stop word is not read
    [InlineData("UUID", nameof(CfqEfCore.DdlFamily.Uuid))]
    [InlineData("timestamp(6)", nameof(CfqEfCore.DdlFamily.None))]
    [InlineData("uuid_text", nameof(CfqEfCore.DdlFamily.None))]
    [InlineData("numeric(10, 2)", nameof(CfqEfCore.DdlFamily.None))]
    [InlineData("varbinary(max)", nameof(CfqEfCore.DdlFamily.None))]
    [InlineData(null, nameof(CfqEfCore.DdlFamily.None))]
    public void FirstWordDecidesTheFamily(string? columnType, string expected)
    {
        Assert.Equal(expected, CfqEfCore.DdlFamilyOf(columnType).ToString());
    }

    [Fact]
    public void SerialMapsUnderReadsTheProviderHint()
    {
        // The hint is normalized to a CLOSED allowlist, the same table in every language. No name, the empty
        // string, whitespace and any name outside the allowlist (a typo, an unknown provider, a dialect the
        // allowlist does not name) are no dialect (null); mysql and mariadb in any case, a mysql+ or mariadb+
        // driver spelling and a dotted provider name containing MySql or MariaDb (Pomelo's and Oracle's MySQL
        // providers, MariaDB through them; a SUBSTRING test over a name that holds a dot) are the unsigned
        // SERIAL (false); postgresql, postgres, sqlite, mssql, oracle, sqlserver, cockroachdb, the +<driver>
        // forms of the FIVE SQLAlchemy names only (sqlserver+x and cockroachdb+x are no hint) and the dotted
        // provider names containing PostgreSQL, SqlServer, Sqlite or Oracle (Npgsql, the SQL Server and SQLite
        // providers, Oracle's) are allowlisted other dialects where the word is no family (true). One
        // assertion per case.
        Assert.Null(CfqEfCore.SerialMapsUnder(null));
        Assert.Null(CfqEfCore.SerialMapsUnder(""));
        Assert.Null(CfqEfCore.SerialMapsUnder(" "));
        Assert.Null(CfqEfCore.SerialMapsUnder("mysq"));
        Assert.Null(CfqEfCore.SerialMapsUnder("Some.Unknown.Provider"));
        Assert.Null(CfqEfCore.SerialMapsUnder("mongodb"));
        Assert.Null(CfqEfCore.SerialMapsUnder("mongodb+srv"));
        Assert.Null(CfqEfCore.SerialMapsUnder("sqlserver+pyodbc")); // sqlserver takes no +<driver>: no hint
        Assert.Null(CfqEfCore.SerialMapsUnder("cockroachdb+psycopg2")); // nor does cockroachdb
        Assert.Null(CfqEfCore.SerialMapsUnder("mysqlx")); // a bare word gets no substring match
        Assert.Null(CfqEfCore.SerialMapsUnder("postgresqlx"));
        Assert.False(CfqEfCore.SerialMapsUnder("mysql"));
        Assert.False(CfqEfCore.SerialMapsUnder("MariaDB"));
        Assert.False(CfqEfCore.SerialMapsUnder("mysql+pymysql"));
        Assert.False(CfqEfCore.SerialMapsUnder("mariadb+pymysql"));
        Assert.False(CfqEfCore.SerialMapsUnder("MariaDB+mariadbconnector"));
        Assert.False(CfqEfCore.SerialMapsUnder("Pomelo.EntityFrameworkCore.MySql"));
        Assert.False(CfqEfCore.SerialMapsUnder("MySql.EntityFrameworkCore"));
        Assert.False(CfqEfCore.SerialMapsUnder("Some.MariaDb.Provider"));
        Assert.True(CfqEfCore.SerialMapsUnder("postgresql"));
        Assert.True(CfqEfCore.SerialMapsUnder("postgres"));
        Assert.True(CfqEfCore.SerialMapsUnder("sqlite"));
        Assert.True(CfqEfCore.SerialMapsUnder("mssql"));
        Assert.True(CfqEfCore.SerialMapsUnder("oracle"));
        Assert.True(CfqEfCore.SerialMapsUnder("sqlserver"));
        Assert.True(CfqEfCore.SerialMapsUnder("cockroachdb"));
        Assert.True(CfqEfCore.SerialMapsUnder("postgresql+psycopg2"));
        Assert.True(CfqEfCore.SerialMapsUnder("postgres+asyncpg"));
        Assert.True(CfqEfCore.SerialMapsUnder("sqlite+pysqlite"));
        Assert.True(CfqEfCore.SerialMapsUnder("mssql+pyodbc"));
        Assert.True(CfqEfCore.SerialMapsUnder("oracle+cx_oracle"));
        Assert.True(CfqEfCore.SerialMapsUnder("Contoso.MyPostgreSQLFork.Provider")); // the dotted substring test: it contains postgresql
        Assert.True(CfqEfCore.SerialMapsUnder("Npgsql.EntityFrameworkCore.PostgreSQL"));
        Assert.True(CfqEfCore.SerialMapsUnder("Microsoft.EntityFrameworkCore.SqlServer"));
        Assert.True(CfqEfCore.SerialMapsUnder("Microsoft.EntityFrameworkCore.Sqlite"));
        Assert.True(CfqEfCore.SerialMapsUnder("Oracle.EntityFrameworkCore"));
    }

    [Fact]
    public void DdlWordsStripArgumentListsAndCutAtTheFirstStopWord()
    {
        Assert.Equal(new[] { "bigint", "unsigned" }, CfqEfCore.DdlWords("bigint(20) unsigned CONSTRAINT pk PRIMARY KEY"));
        Assert.Equal(new[] { "bigint", "unsigned" }, CfqEfCore.DdlWords("BIGINT UNSIGNED NOT NULL"));
        Assert.Equal(new[] { "bigint", "unsigned", "zerofill" }, CfqEfCore.DdlWords("BIGINT UNSIGNED ZEROFILL"));
        Assert.Equal(new[] { "time", "with", "time", "zone" }, CfqEfCore.DdlWords("time(6) with time zone"));
        Assert.Equal(new[] { "int" }, CfqEfCore.DdlWords("int CHECK (x IN (1, 2))"));
        Assert.Empty(CfqEfCore.DdlWords(null));
        Assert.Empty(CfqEfCore.DdlWords("   "));
    }
}

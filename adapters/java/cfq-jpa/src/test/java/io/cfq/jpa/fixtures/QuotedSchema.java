// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

/** The table name is plain; the schema is a quoted identifier, which both entry points refuse. */
@Entity
@Table(name = "quoted_schema_items", schema = "`archive`")
public class QuotedSchema {
  @Id
  @Column(name = "id")
  private Long id;
}

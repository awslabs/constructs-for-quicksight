package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import org.hibernate.annotations.JavaType;
import org.hibernate.annotations.JdbcType;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.annotations.Type;
import org.hibernate.type.SqlTypes;
import org.hibernate.type.descriptor.java.StringJavaType;
import org.hibernate.type.descriptor.jdbc.VarcharJdbcType;

/**
 * One Hibernate type annotation per column, each of which changes what is stored in a way the metamodel
 * does not show, so the metamodel path refuses it until an override names the column. Canonical order
 * visits a_code, b_jdbc, c_type and d_java in that order.
 */
@Entity
@Table(name = "tagged")
public class Tagged {
  @Id
  @Column(name = "id")
  private Long id;

  @JdbcTypeCode(SqlTypes.VARCHAR)
  @Column(name = "a_code")
  private String aCode;

  @JdbcType(VarcharJdbcType.class)
  @Column(name = "b_jdbc")
  private String bJdbc;

  @Type(UpperCaseType.class)
  @Column(name = "c_type")
  private String cType;

  @JavaType(StringJavaType.class)
  @Column(name = "d_java")
  private String dJava;
}

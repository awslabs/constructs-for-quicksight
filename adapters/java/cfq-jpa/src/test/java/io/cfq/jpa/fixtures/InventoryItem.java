package io.cfq.jpa.fixtures;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.math.BigDecimal;
import java.time.Instant;
import org.hibernate.annotations.Comment;

/**
 * The fixture behind adapters/testdata/expected/inventory_item.json. Zone (mixed case), ﬁll_pct
 * (begins with U+FB01, the fi ligature) and 📦_count (begins with U+1F4E6, an emoji) are STORAGE names
 * through @Column(name); the fields behind them are ASCII identifiers (the two non-ASCII names cannot
 * be identifiers). The adapter emits the storage name. The pom's sourceEncoding is UTF-8, so the
 * literals survive compilation; the emoji is a surrogate pair in the class file's UTF-16 constant.
 * The status comment is the golden's description, seven parts in this order: Lifecycle, the no-break
 * space U+00A0, state, the form feed U+000C, the control character U+001F, the line separator U+2028,
 * ACTIVE,RETIRED. An annotation value is a compile-time constant, and a cast of an int literal to char
 * inside a string concatenation of constants IS one (JLS 15.29), so each character is spelled as a
 * (char) 0x... cast, never as a unicode escape, which a document tool would materialize into the
 * character itself, and never as an octal escape, which stops at U+00FF.
 */
@Entity
@Table(name = "inventory_items")
public class InventoryItem {
  /** The golden's status description; TableSchemaJsonTest builds the same string from code points. */
  public static final String STATUS_COMMENT =
      "Lifecycle" + (char) 0xA0 + "state" + (char) 0x0C + (char) 0x1F + (char) 0x2028 + "ACTIVE,RETIRED";

  public enum Status {
    ACTIVE,
    RETIRED
  }

  @Id
  @Column(name = "id")
  private Long id;

  @Column(name = "Zone", nullable = false)
  private String zone;

  @Column(name = "ﬁll_pct")
  private Double fillPct;

  @Column(name = "📦_count")
  private Integer boxCount;

  @Column(name = "sku", nullable = false)
  private String sku;

  @Column(name = "quantity_on_hand", nullable = false)
  private int quantityOnHand;

  @Column(name = "unit_price", nullable = false, precision = 18, scale = 2)
  private BigDecimal unitPrice;

  @Column(name = "weight_kg")
  private Double weightKg;

  @Column(name = "in_stock", nullable = false)
  private boolean inStock;

  @Column(name = "received_at", nullable = false)
  private Instant receivedAt;

  @Enumerated(EnumType.STRING)
  @Column(name = "status", nullable = false)
  @Comment(STATUS_COMMENT)
  private Status status;
}

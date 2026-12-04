# File Layout DTO Rules

A file case creates a new DTO `{PackagePath}.model.dto.{DtoName}` for the file's records. It is never an existing class.

## Layout input
One entry per field, in file order:

| Item | Required | Notes |
|---|---|---|
| name | yes | lowerCamelCase Java field name |
| java_type | yes | `String`, `Long`, `Integer`, `BigDecimal`, `Boolean`, `LocalDate`, `LocalDateTime` |
| description | yes | Korean description, written as the field Javadoc |
| length | fixed-length only | byte length, > 0 |

CSV also has `has_header` (true when the first line is a header).

## Layout file
When the user gives a layout file (md table, csv, txt, ...), read it and build the field list from it.
Show the parsed fields in the plan so the user can correct them. If a column cannot be mapped (no name, no type, no length for fixed), ask.

## Class
```java
@Data
@Builder
@AllArgsConstructor
@NoArgsConstructor
public class {DtoName} {
    /** {Description} */
    @FixedData({Length})      // fixed-length only
    private {JavaType} {FieldName};
}
```
- `@FixedData` is `kr.co.openlabs.fico.framework.internal.annotations.FixedData`.
- Fields match the layout 1:1 in name, order and type.

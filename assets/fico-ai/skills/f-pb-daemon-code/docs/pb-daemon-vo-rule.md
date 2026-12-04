# Daemon VO Class Design Rules

## Core Principles
Daemon In/Out VOs map the whole fixed-length queue message with `@FixedData`.
The mapping rules are the online rules (`f-pb-fixed-online-code`), with these differences:

| | Online VO | Daemon VO |
|---|---|---|
| Top-level `Inner` wrapper | Required | **None** — fields are declared directly on the VO |
| Field description | `@Schema(description = ...)` | Field Javadoc `/** {Description} */` (no `@Schema`) |
| Class annotations | `@Data @NoArgsConstructor @Schema` | `@Data @Builder @NoArgsConstructor @AllArgsConstructor` |

Reference: `{ServiceId}In` in `docs/daemon-project-context.md`.

## Naming Convention
- **Input VO**: `{ServiceId}In.java`, **Output VO**: `{ServiceId}Out.java`
- Package: the daemon module's `model.vo` subpackage
- Both VOs are always generated. A spec with no input or output fields is not generated: ask the user to register the fields in FICO Admin. Never use `Void`.

## Class Structure

```java
/**
 * {ServiceKoreanName} 고정길이 입력 VO ({InBytes} bytes)
 *
 * <pre>
 * [필드 구조]
 * - {FieldName} ({Length} bytes) : {Description}
 * - Total: {InBytes} bytes
 * </pre>
 *
 * @author FICO AI
 * @since {CurrentDate}
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class {ServiceId}In {

    /**
     * {Description}
     */
    @FixedData(length = {Length}, padType = PAD_TYPE.{PadType}, padChar = '{PadChar}')
    private {JavaType} {FieldName};
}
```

- The class Javadoc lists every top-level field with its length and description, and `Total:` = the sum of the top-level lengths (a LIST counts `size` × item length, an OBJECT its fields' lengths).
- Do NOT declare a field named `inner` or a class named `Inner`.

## Imports
- `kr.co.openlabs.fico.framework.internal.annotations.FixedData`
- `kr.co.openlabs.fico.framework.internal.annotations.FixedData.PAD_TYPE` (when `PAD_TYPE` is used)
- `kr.co.openlabs.fico.framework.internal.annotations.FixedVo` (if an OBJECT field exists)
- `kr.co.openlabs.fico.framework.internal.annotations.FixedList` and `java.util.List` (if a LIST field exists)

## fico-mcp / fico-webadmin I/O Spec to VO Class (Fixed Data Format)

This section defines the rules for converting I/O specifications retrieved from fico-mcp or fico-webadmin resources into Java VO classes with Fixed Data Format annotations.

### JSON to Java Code Mapping

| JSON Field | Purpose | Java Code Mapping | Notes |
|---|---|---|---|
| `fieldName` | Field name | Variable name + field Javadoc | Use camelCase as-is |
| `description` | Field description | Field Javadoc `/** {Description} */` | If absent, use `fieldName` as description |
| `dataType` | Data type | Java type (see Data Type Mapping below) | |
| `type` | Field category | PLAIN → `@FixedData`, OBJECT → `@FixedVo`, LIST → `@FixedList` | If `type` is absent, treat as PLAIN |
| `length` | Fixed length | `@FixedData(length = {Length})` | Required for PLAIN type |
| `padType` | Padding direction | `PAD_TYPE.RIGHT` or `PAD_TYPE.LEFT` | JSON `"RIGHT"` → `PAD_TYPE.RIGHT`, `"LEFT"` → `PAD_TYPE.LEFT` |
| `padChar` | Padding character | `padChar = '{PadChar}'` | Optional. JSON string → Java char (`"0"` → `'0'`, `" "` → `' '`). If absent or null in the spec, omit the attribute |
| `objectTypeRefName` | Nested class name | `public static class {ServiceId}{ObjectTypeRefName}` | Capitalize first letter; if absent, use capitalized `fieldName`. MUST be static inner class, NOT separate file |
| `size` | List max count | `@FixedList(size = {Size})` | Required for LIST type |
| `properties` | Nested fields | Nested static class fields | Recursively apply same mapping rules |

### Data Type Mapping

| JSON `dataType` | Java Type |
|-----------------|-----------|
| `java.lang.String` | `String` |
| `java.lang.Integer` | `Integer` |
| `java.lang.Long` | `Long` |
| `java.lang.Double` | `Double` |
| `java.lang.Float` | `Float` |
| `java.lang.Boolean` | `Boolean` |
| `java.math.BigInteger` | `BigInteger` |
| `java.math.BigDecimal` | `BigDecimal` |
| `java.sql.Timestamp` | `Timestamp` |
| `[B` | `byte[]` |

### Field Type Annotation Rules

#### PLAIN Type

```java
/** {Description} */
@FixedData(length = {Length}, padType = PAD_TYPE.{PadType}, padChar = '{PadChar}')
private {JavaType} {FieldName};
```

- `length` and `padType` are mandatory. `padChar` is optional: write it when the spec gives one, and remove the whole `padChar = ...` attribute when it does not (the framework applies a default based on the field type). Never leave `{PadChar}` in the code.

#### OBJECT Type

```java
/** {Description} */
@FixedVo
private {ServiceId}{FieldName} {FieldName};
```

- Use `@FixedVo` instead of `@FixedData` (no `length`, `padType`, `padChar`)
- Requires a **static inner class** inside the parent VO

#### LIST Type

```java
/** {Description} */
@FixedList(size = {Size})
private List<{ServiceId}{FieldName}> {FieldName};
```

- Use `@FixedList` with `size` attribute
- Generic type specifies the inner class for list items

### Nested Class Rules

> **CRITICAL: All nested types MUST be generated as static inner classes, NOT as separate files.**

- **OBJECT** or **OBJECT inside LIST** MUST be generated as a **static inner class** within the parent VO class
- **DO NOT create separate `.java` files** for nested object types
- Nested classes are never named `Inner`

### Naming Rules

| Element | Rule |
|---------|------|
| Main Class Name | `{ServiceId}In`, `{ServiceId}Out` |
| Nested Class Name (OBJECT/LIST item) | `{ServiceId}{ObjectTypeRefName}` (fallback: `{ServiceId}{FieldName}`) |
| Field Name | Use `fieldName` value as-is (maintain camelCase) |
| Nested Class Location | **MUST be a static inner class of the top-level VO** |

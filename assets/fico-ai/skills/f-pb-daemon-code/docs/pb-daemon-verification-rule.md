# Daemon Code Verification Rules

Verify only the three files created in this run (`{ServiceId}In`, `{ServiceId}Out`, `{ServiceId}Service`).

## Common
1. No duplicate imports. No fully qualified class names in code (import + simple name).
2. Indentation: 4 spaces (no tabs).
3. No template placeholder left (`{ServiceId}`, `{FieldName}`, `{Length}`, `{InBytes}`, ...).

## Service
4. Class annotations: `@Slf4j`, `@Service`, `@RequiredArgsConstructor`, `@ConditionalOnProperty(name = "daemon.queue.enabled", havingValue = "true")`.
5. `extends PBDaemonService<{ServiceId}In, {ServiceId}Out>` — `Void` is not allowed.
6. `doExecute`: `protected`, `@Override`, `@Transactional`, parameters `({ServiceId}In input, DaemonContext context)`, return type `DaemonServiceResult<{ServiceId}Out>`.
7. The body keeps the `// TODO` business-logic comment and returns `DaemonServiceResult.success(context, output)`.
8. Required imports: `PBDaemonService`, `DaemonContext`, `DaemonServiceResult`, `Service`, `RequiredArgsConstructor`, `Slf4j`, `ConditionalOnProperty`, `Transactional`, and both VOs.
9. JavaDoc: Title + `@author` + `@since` + 서비스아이디/서비스한글명/설명 + 고정길이 전문 구조 + 설정 등록 가이드 + 변경 정보 table.

## VO
10. Class annotations `@Data`, `@Builder`, `@NoArgsConstructor`, `@AllArgsConstructor`. No `Inner` wrapper class and no `inner` field.
11. Every field has exactly one of `@FixedData`, `@FixedVo`, `@FixedList`; `@FixedData` has `length` and `padType`; `@FixedList` has `size`.
12. Every field has a Javadoc description. No `@Schema`.
13. Fields match the spec 1:1 (name, order, Java type per the Data Type Mapping table, length, padding).
14. The class Javadoc `Total:` equals the sum of the field lengths, and matches the byte counts in the Service comment.
15. Nested OBJECT/LIST types are static inner classes with `@Data @Builder @AllArgsConstructor @NoArgsConstructor`; no separate files.

## Placeholder Replacements

| Placeholder | Replace With | Source |
|-------------|--------------|--------|
| `{PackagePath}` | Daemon module base package, from the current project (e.g. `{basePackage}.daemon`) | Project structure |
| `{ServiceId}` | Service ID (uppercase) | fico-mcp |
| `{ServiceKoreanName}` | Service Korean name | fico-mcp |
| `{ServiceDescription}` | Service description | fico-mcp |
| `{CurrentDate}` | Generation date (YYYY.MM.DD) | Current date |
| `{AuthorName}` | Author | User input or `FICO AI` |
| `{ChangeDescription}` | Change description | User input or `프로그램 신규 작성` |
| `{InBytes}` / `{OutBytes}` | Total byte length of the In/Out VO | Sum of the spec lengths |
| `{FieldName}` | Field name | fico-mcp |
| `{Description}` | Field description | fico-mcp |
| `{JavaType}` | Java type | Data Type Mapping |
| `{Length}` | Fixed length | fico-mcp |
| `{PadType}` | RIGHT / LEFT | fico-mcp |
| `{PadChar}` | Padding char (remove the attribute if the spec has none) | fico-mcp |
| `{Size}` | List max count | fico-mcp |

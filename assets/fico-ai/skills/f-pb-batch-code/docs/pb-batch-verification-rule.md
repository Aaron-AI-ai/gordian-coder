# Batch Code Verification Rules

Verify only the files created in this run.

## Common
1. No template placeholder left (`{JobName}`, `{StepName}`, `{DtoName}`, `{ReaderQueryId}`, ...).
2. No duplicate imports; indentation 4 spaces.
3. Class Javadoc: 제목, `@author`, `@since`, 서비스아이디 / 서비스한글명 / 설 명, 변경 정보 table.

## Job
4. `extends BaseJob`; `JOB_NAME` equals the class name; `STEP_NAME = JOB_NAME + DEFAULT_STEP_POSTFIX`.
5. Chunk: the Step is injected with `@Qualifier({StepName}.STEP_BEAN_NAME)`. Tasklet: the tasklet is injected by type and `step()` returns `getStep(STEP_NAME, tasklet)`.

## Chunk Step
6. `extends BaseChunk<In, Out>` with the types of the case; `STEP_BEAN_NAME` constant; `execute` and `step` present.
7. `queryId` / `statementId` strings are exactly the plan's IDs; the SqlSessionFactory qualifiers match the plan's datasources.
8. The business-logic block keeps its TODO.

## Tasklet
9. `extends BaseTasklet` (select) or `FixedDataFileReadTasklet<{DtoName}>` (fixed); `execute` present; fixed has `process`.
10. The Mapper comes from `{Datasource}SqlSession` and the planned method is called.

## Parallel
11. `Parallel{JobName}`: `JOB_NAME = "Parallel{JobName}"`, `.partitioner({JobName}.STEP_NAME, ...)`.
12. The Partitioner `implements Partitioner`; the Step reads `stepExecutionContext[runStart...]` / `[runEnd...]`.

## DTO
13. Fields match the layout (name, order, type); fixed-length fields all have `@FixedData(length)`.
14. `@Data @Builder @AllArgsConstructor @NoArgsConstructor`; every field has a Javadoc description.

## Placeholder Replacements

| Placeholder | Replace With | Source |
|---|---|---|
| `{PackagePath}` | `-batch` module base package | Project structure |
| `{ModuleName}` / `{Profile}` | module name / a Spring profile, in the run example | Project structure |
| `{JobName}` | Job class name (ends with `Job`) | User |
| `{JobKoreanName}` / `{JobDescription}` | Korean name / 1–2 sentence description | User request |
| `{StepName}` / `{StepField}` | `{JobBase}Step` / the same in lowerCamelCase | Naming rule |
| `{TaskletName}` | Tasklet class name | Naming rule |
| `{PartitionerName}` | `Parallel{JobBase}Partitioner` | Naming rule |
| `{RangeStartParam}` / `{RangeEndParam}` / `{RangeType}` | `startLine` / `endLine` / `int` (file reader) or `startKey` / `endKey` / `long` (DB reader) | Case |
| `{HeaderLines}` | `1` when the CSV's first line is a header (`has_header`), else `0`. `setLinesToSkip` replaces BaseCsvFileReader's own skip of 1 | Layout |
| `{DtoName}` | New file layout DTO class name | Layout |
| `{DbDto}` / `{DbDtoName}` | DB DTO fully qualified / simple name | The chosen query's type |
| `{ReaderQueryId}` / `{WriterStatementId}` | `{namespace}.{id}` | Plan |
| `{ReaderDatasource}` / `{WriterDatasource}` / `{Datasource}` | `primary` or `secondary` | Plan |
| `{MapperInterface}` / `{MapperSimpleName}` / `{MapperField}` | Mapper FQN / simple name / lowerCamelCase field | Plan |
| `{MapperMethod}` / `{MapperArgs}` / `{ResultType}` | Mapper method, its arguments, its list element type | Mapper interface signature |
| `{FieldName}` / `{JavaType}` / `{Length}` / `{Description}` | One per layout field (repeat the field block) | Layout |
| `{CurrentDate}` / `{AuthorName}` / `{ChangeDescription}` | `yyyy.MM.dd` / user or `FICO AI` / `프로그램 신규 작성` | — |

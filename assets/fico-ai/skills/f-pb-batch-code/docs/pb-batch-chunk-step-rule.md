# Chunk Step Rules

1. `@Slf4j @Configuration public class {StepName} extends BaseChunk<{InputType}, {OutputType}>` (`kr.co.openlabs.fico.framework.batch.chunk.BaseChunk`).
   - DB → DB: `<{DbDtoName}, {DbDtoName}>`
   - file → DB: `<{DtoName}, {DbDtoName}>` (the file layout DTO is read, the DB DTO is written)
   - DB → CSV: `<{DbDtoName}, {DtoName}>`
2. `public static final String STEP_BEAN_NAME = "{StepName}" + DEFAULT_STEP_BEAN_POSTFIX;`
3. Inject `PlatformTransactionManager transactionManager` and the SqlSessionFactory of each datasource used:
   `@Autowired @Qualifier("{Datasource}SqlSessionFactory") private SqlSessionFactory {datasource}SqlSessionFactory;`
   The reader uses the plan's reader datasource, the writer the writer datasource.
4. `preProcess()` / `postProcess()` log the step execution. In a step that a parallel job also uses, `preProcess()` puts the default range (0) into the execution context when it is missing.
5. `execute({InputType} data)` keeps the business-logic block:
   ```java
   /* ------------- 비즈니스 로직 구현 부 - 시작 ------------- */
   // TODO: ...
   /* ------------- 비즈니스 로직 구현 부 - 종료 ------------- */
   ```
   When input and output types differ, the conversion is the TODO; return a new `{OutputType}` so it compiles.
6. Reader / writer beans are `@Bean @StepScope` methods named `{stepBean}Reader` / `{stepBean}Writer`:
   - DB reader: `MyBatisPagingItemReaderBuilder` with `.pageSize(100)`, `.queryId("{ReaderQueryId}")` (the full `{namespace}.{id}`), `.parameterValues(...)` with the range keys.
   - DB writer: `MyBatisBatchItemWriterBuilder` with `.statementId("{WriterStatementId}")`.
   - CSV reader: `BaseCsvFileReader.getBaseCsvFileReader({DtoName}.class, getParameter("readFilePath"))`.
   - fixed reader: `BaseFixedDataFileReader.getBaseFixedDataFileReader({DtoName}.class, getParameter("readFilePath"), getParameter("readEncoding", "UTF-8"), lineToSkip, maxItemCount)`.
   - JSON reader: `BaseJsonFileReader.getBaseJsonFileReader({DtoName}.class, getParameter("readFilePath"))`.
   - CSV writer: `BaseCsvFileWriter.getBaseCsvFileWriter({DtoName}.class, getParameter("writeFilePath"))`.
7. `@Override @Bean(STEP_BEAN_NAME) public Step step()` builds `getStepBuilder(STEP_BEAN_NAME).<In, Out>chunk(10, transactionManager).reader(...).processor(super.baseStepProcessor()).writer(...).build()`.
8. The query / statement IDs must exist in the project's Mapper XML for every DBMS folder. Never write an ID that is not there.

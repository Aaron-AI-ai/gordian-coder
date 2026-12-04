# Tasklet Rules

1. `@Slf4j @StepScope @Service public class {TaskletName}`:
   - `tasklet-select-db`: `extends BaseTasklet` (`kr.co.openlabs.fico.framework.batch.tasklet.BaseTasklet`)
   - `tasklet-fixed-to-db`: `extends FixedDataFileReadTasklet<{DtoName}>` (`kr.co.openlabs.fico.framework.batch.tasklet.FixedDataFileReadTasklet`)
2. The Mapper comes from the datasource's SqlSession in the constructor:
   ```java
   public {TaskletName}(@Qualifier("{Datasource}SqlSession") @Autowired SqlSession sqlSession) {
       this.{mapperField} = sqlSession.getMapper({MapperSimpleName}.class);
   }
   ```
3. `execute(StepContribution, ChunkContext)` returns `RepeatStatus.FINISHED` and keeps the business-logic block with a TODO.
   - select: calls `{mapperField}.{MapperMethod}(...)` with the arguments its signature needs (read the Mapper interface).
   - fixed: calls `startReadFile(getParameter("readFilePath"), Constants.CHARSET_UTF_8)`.
4. fixed only: `process({DtoName} data)` with `@Transactional(transactionManager = "{Datasource}TransactionManager")` converts the layout DTO to what the Mapper method takes (TODO) and calls `{mapperField}.{MapperMethod}(...)`.
5. select only: `execute` carries `@Transactional(transactionManager = "{Datasource}TransactionManager")`.

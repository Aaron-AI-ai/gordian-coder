# Parallel (Partition) Rules

Parallel adds two files to a chunk job whose writer is the DB: `Parallel{JobName}` and `Parallel{JobBase}Partitioner`.
The chunk Job `{JobName}` and its Step are still generated: the Step runs alone through `{JobName}` and as the worker of `Parallel{JobName}`.

## Parallel Job (`templates/ParallelJobTemplate.java`)
1. `@Slf4j @Configuration public class Parallel{JobName} extends BaseJob`.
2. Constants: `JOB_NAME = "Parallel{JobName}"`, `STEP_NAME`, `PARTITON_MANAGER_NAME`, `PARTITONER_NAME`, `PARTITON_HANDLER_NAME` (`JOB_NAME + DEFAULT_PARTITON_*_POSTFIX`, the framework's spelling).
3. Injects the worker Step `@Qualifier({StepName}.STEP_BEAN_NAME)`, the `Partitioner` and the `PartitionHandler`.
4. `step()` is the manager: `getStepBuilder(PARTITON_MANAGER_NAME).partitioner({JobName}.STEP_NAME, jobPartitioner).partitionHandler(jobPartitionHandler).build()`.
5. `@JobScope` beans: `partitionHandler(@Value("#{jobParameters[gridSize]}") int gridSize)` → `getPartitionHandler(step, gridSize)`, and the partitioner built from the range job parameters.

## Ranges

| Reader | Job parameters | Execution context keys | Worker reader |
|---|---|---|---|
| CSV / fixed | `startLine`, `endLine` | `runStartLine`, `runEndLine` | skip `runStartLine - 1` lines (+ header lines for CSV), read `runEndLine - runStartLine + 1` |
| JSON | `startLine`, `endLine` (item numbers) | `runStartLine`, `runEndLine` | `setCurrentItemCount(runStartLine - 1)`, `setMaxItemCount(runEndLine)` |
| DB | `startKey`, `endKey` | `runStartKey`, `runEndKey` | `.parameterValues(Map.of("runStartKey", ..., "runEndKey", ...))`; the select must filter `BETWEEN #{runStartKey} AND #{runEndKey}` |

- Line partitioner: `templates/PartitionerLineTemplate.java` (the reference algorithm: `limit = ceil(total / gridSize)`).
- Key partitioner: `templates/PartitionerKeyTemplate.java` (same algorithm over numeric keys).
- The worker Step reads the keys with `@Value("#{stepExecutionContext[...]}")` and, in `preProcess()`, puts 0 when they are missing so the single job still runs (0 = no range).
- A DB reader's query without `#{runStartKey}` / `#{runEndKey}` cannot be partitioned: ask the user to add the condition with `/f-db-access-mapper-gen`.
- Running: `--spring.batch.job.name=Parallel{JobName} gridSize=4 startLine=1 endLine=10000` (or `startKey` / `endKey`).

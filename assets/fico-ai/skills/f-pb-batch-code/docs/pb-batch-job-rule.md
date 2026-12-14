# Batch Job Rules

## Chunk Job (`templates/ChunkJobTemplate.java`)
1. `@Configuration`, `public class {JobName} extends BaseJob` (`kr.co.openlabs.fico.framework.batch.BaseJob`).
2. Constants:
   - `public static final String JOB_NAME = "{JobName}";` — the exact class name.
   - `public static final String STEP_NAME = JOB_NAME + DEFAULT_STEP_POSTFIX;`
3. The Step is injected with `@Autowired @Qualifier({StepName}.STEP_BEAN_NAME) private Step {stepField};`.
4. `@Bean(JOB_NAME) @Override public Job job() { return getJob(JOB_NAME); }`
5. `@Bean(STEP_NAME) @Override public Step step() { return {stepField}; }`

## Tasklet Job (`templates/TaskletJobTemplate.java`)
1. Same class shape and constants.
2. The tasklet is injected by type: `@Autowired private {TaskletName} tasklet;` (no `@Qualifier`).
3. `step()` returns `getStep(STEP_NAME, tasklet)`.

## Parallel Job (`templates/ParallelJobTemplate.java`)
See `pb-batch-partition-rule.md`.

## Comments
Class Javadoc follows the reference header: 제목, `@author`, `@since`, `<pre>{@code` with 서비스아이디 / 서비스한글명 / 설 명, `[Job 구성]` tree, `[실행 방법]`, and the 프로그램 변경 정보 table.

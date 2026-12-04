package {PackagePath}.partition.job;

import org.springframework.batch.core.Job;
import org.springframework.batch.core.Step;
import org.springframework.batch.core.configuration.annotation.JobScope;
import org.springframework.batch.core.partition.PartitionHandler;
import org.springframework.batch.core.partition.support.Partitioner;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import {PackagePath}.chunk.job.{JobName};
import {PackagePath}.chunk.step.{StepName};
import {PackagePath}.partition.{PartitionerName};
import kr.co.openlabs.fico.framework.batch.BaseJob;
import lombok.extern.slf4j.Slf4j;

/**
 * 제목 : {JobKoreanName} 병렬 Job
 *
 * @author {AuthorName}
 * @since {CurrentDate}
 *
 * <pre>{@code
 * 서비스아이디 : Parallel{JobName}
 * 서비스한글명 : {JobKoreanName} 병렬 배치
 * 설 명 : {JobDescription}
 *
 * [Job 구성]
 * Parallel{JobName}
 * └── Manager Step (Partition)
 *     ├── {PartitionerName} (범위 분할)
 *     └── {StepName} x gridSize (Worker, 병렬 실행)
 *
 * [실행 방법]
 * java -jar {ModuleName}-batch.jar --spring.batch.job.name=Parallel{JobName} gridSize=4 {RangeStartParam}=1 {RangeEndParam}=10000
 *
 * =================================================================================================
 * <<< 프로그램 변경 정보 >>>
 * -------------------------------------------------------------------------------------------------
 * 변경 일자 : 변경자 : 변경 내역
 * -------------------------------------------------------------------------------------------------
 * {CurrentDate} : {AuthorName} : {ChangeDescription}
 * =================================================================================================
 * }</pre>
 */
@Slf4j
@Configuration
public class Parallel{JobName} extends BaseJob {
    public static final String JOB_NAME = "Parallel{JobName}";
    public static final String STEP_NAME = JOB_NAME + DEFAULT_STEP_POSTFIX;
    public static final String PARTITON_MANAGER_NAME = JOB_NAME + DEFAULT_PARTITON_MANAGER_POSTFIX;
    public static final String PARTITONER_NAME = JOB_NAME + DEFAULT_PARTITONER_POSTFIX;
    public static final String PARTITON_HANDLER_NAME = JOB_NAME + DEFAULT_PARTITON_HANDLER_POSTFIX;

    @Autowired
    @Qualifier({StepName}.STEP_BEAN_NAME)
    private Step {StepField};

    @Autowired
    @Qualifier(PARTITONER_NAME)
    private Partitioner jobPartitioner;

    @Autowired
    @Qualifier(PARTITON_HANDLER_NAME)
    private PartitionHandler jobPartitionHandler;

    @Bean(JOB_NAME)
    @Override
    public Job job() {
        return getJob(JOB_NAME);
    }

    @Bean(PARTITON_MANAGER_NAME)
    @Override
    public Step step() {
        return getStepBuilder(PARTITON_MANAGER_NAME)
                .partitioner({JobName}.STEP_NAME, jobPartitioner)
                .partitionHandler(jobPartitionHandler)
                .build();
    }

    @Bean(PARTITON_HANDLER_NAME)
    @JobScope
    PartitionHandler partitionHandler(@Value("#{jobParameters[gridSize]}") int gridSize) {
        log.debug("gridSize : {}", gridSize);
        return getPartitionHandler({StepField}, gridSize);
    }

    @Bean(PARTITONER_NAME)
    @JobScope
    Partitioner partitioner(
            @Value("#{jobParameters[{RangeStartParam}]}") {RangeType} start, @Value("#{jobParameters[{RangeEndParam}]}") {RangeType} end) {
        log.debug("{RangeStartParam}:{}, {RangeEndParam}:{}", start, end);
        return new {PartitionerName}(start, end);
    }
}

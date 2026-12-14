package {PackagePath}.chunk.step;

import java.util.HashMap;
import java.util.Map;

import org.apache.ibatis.session.SqlSessionFactory;
import org.mybatis.spring.batch.MyBatisBatchItemWriter;
import org.mybatis.spring.batch.builder.MyBatisBatchItemWriterBuilder;
import org.mybatis.spring.batch.MyBatisPagingItemReader;
import org.mybatis.spring.batch.builder.MyBatisPagingItemReaderBuilder;
import org.springframework.batch.item.ExecutionContext;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.batch.core.Step;
import org.springframework.batch.core.configuration.annotation.StepScope;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.transaction.PlatformTransactionManager;

import {DbDto};
import kr.co.openlabs.fico.framework.batch.chunk.BaseChunk;
import lombok.extern.slf4j.Slf4j;

/**
 * 제목 : {JobKoreanName} Step
 *
 * @author {AuthorName}
 * @since {CurrentDate}
 *
 * <pre>{@code
 * 서비스아이디 : {StepName}
 * 서비스한글명 : {JobKoreanName} 스텝
 * 설 명 : {JobDescription}
 *
 * [처리 흐름]
 * Reader: DB 조회({ReaderDatasource}) → Processor: execute() → Writer: DB 저장({WriterDatasource})
 *
 * [개발자 가이드]
 * - execute()에 업무 로직(변환/검증/필터링)을 구현한다.
 * - 병렬 Job(Parallel{JobName})의 Worker Step으로도 사용된다.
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
public class {StepName} extends BaseChunk<{DbDtoName}, {DbDtoName}> {

    public static final String STEP_BEAN_NAME = "{StepName}" + DEFAULT_STEP_BEAN_POSTFIX;
    /** 병렬 실행 시 파티셔너가 넣는 범위 키 (단독 실행 시 0 = 전체) */
    public static final String RUN_START = "runStartKey";
    public static final String RUN_END = "runEndKey";

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    @Qualifier("{ReaderDatasource}SqlSessionFactory")
    private SqlSessionFactory readerSqlSessionFactory;

    @Autowired
    @Qualifier("{WriterDatasource}SqlSessionFactory")
    private SqlSessionFactory writerSqlSessionFactory;

    /********** batch 전처리 **********/
    @Override
    public void preProcess() {
        log.debug("{StepName} beforeStep:{}", stepExecution);
        // 병렬 Job(Parallel{JobName})과 Step을 같이 쓰기 위해, 범위가 없으면 0(전체)으로 채운다.
        ExecutionContext context = stepExecution.getExecutionContext();
        if (context.get(RUN_START) == null) {
            context.putLong(RUN_START, 0);
            context.putLong(RUN_END, 0);
        }
    }

    /********** batch 후처리 **********/
    @Override
    public void postProcess() {
        log.debug("{StepName} afterStep:{}", stepExecution);
    }

    @Override
    public {DbDtoName} execute({DbDtoName} data) {
        /* ------------- 비즈니스 로직 구현 부 - 시작 ------------- */
        // TODO: 데이터 변환/가공/검증 로직 구현 (null 반환 시 해당 건 스킵)
        log.debug("processing data : {}", data);
        return data;
        /* ------------- 비즈니스 로직 구현 부 - 종료 ------------- */
    }

    @Bean
    @StepScope
    MyBatisPagingItemReader<{DbDtoName}> {StepField}Reader(
            @Value("#{stepExecutionContext[runStartKey]}") long runStartKey,
            @Value("#{stepExecutionContext[runEndKey]}") long runEndKey) {
        log.debug("{StepField}Reader. runStartKey : {}, runEndKey : {}", runStartKey, runEndKey);
        // 단독 실행(0)이면 범위 조건 없이 전체 조회. Mapper 쿼리는 <if test="runEndKey != null"> 로 범위 조건을 감싼다.
        Map<String, Object> params = new HashMap<>();
        if (runEndKey > 0) {
            params.put(RUN_START, runStartKey);
            params.put(RUN_END, runEndKey);
        }
        return new MyBatisPagingItemReaderBuilder<{DbDtoName}>()
                .pageSize(100)
                .sqlSessionFactory(readerSqlSessionFactory)
                .queryId("{ReaderQueryId}")
                .parameterValues(params)
                .build();
    }

    @Bean
    @StepScope
    MyBatisBatchItemWriter<{DbDtoName}> {StepField}Writer() {
        return new MyBatisBatchItemWriterBuilder<{DbDtoName}>()
                .sqlSessionFactory(writerSqlSessionFactory)
                .statementId("{WriterStatementId}")
                .build();
    }

    @Override
    @Bean(STEP_BEAN_NAME)
    public Step step() {
        return getStepBuilder(STEP_BEAN_NAME)
                .<{DbDtoName}, {DbDtoName}>chunk(10, transactionManager)
                .reader({StepField}Reader(0, 0))
                .processor(super.baseStepProcessor())
                .writer({StepField}Writer())
                .build();
    }
}

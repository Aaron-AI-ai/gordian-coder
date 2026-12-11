package {PackagePath}.chunk.step;

import org.apache.ibatis.session.SqlSessionFactory;
import org.mybatis.spring.batch.MyBatisBatchItemWriter;
import org.mybatis.spring.batch.builder.MyBatisBatchItemWriterBuilder;
import org.springframework.batch.item.ExecutionContext;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.batch.item.file.FlatFileItemReader;
import org.springframework.batch.core.Step;
import org.springframework.batch.core.configuration.annotation.StepScope;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.transaction.PlatformTransactionManager;

import {PackagePath}.model.dto.{DtoName};
import {DbDto};
import kr.co.openlabs.fico.framework.batch.chunk.BaseCsvFileReader;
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
 * Reader: CSV 파일(readFilePath) → Processor: execute() 변환 → Writer: DB 저장({WriterDatasource})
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
public class {StepName} extends BaseChunk<{DtoName}, {DbDtoName}> {

    public static final String STEP_BEAN_NAME = "{StepName}" + DEFAULT_STEP_BEAN_POSTFIX;
    /** 병렬 실행 시 파티셔너가 넣는 범위 키 (단독 실행 시 0 = 전체) */
    public static final String RUN_START = "runStartLine";
    public static final String RUN_END = "runEndLine";

    @Autowired
    private PlatformTransactionManager transactionManager;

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
            context.putInt(RUN_START, 0);
            context.putInt(RUN_END, 0);
        }
    }

    /********** batch 후처리 **********/
    @Override
    public void postProcess() {
        log.debug("{StepName} afterStep:{}", stepExecution);
    }

    @Override
    public {DbDtoName} execute({DtoName} data) {
        /* ------------- 비즈니스 로직 구현 부 - 시작 ------------- */
        // TODO: {DtoName} -> {DbDtoName} 필드 매핑/변환 구현 (null 반환 시 해당 건 스킵)
        log.debug("processing data : {}", data);
        {DbDtoName} result = new {DbDtoName}();
        return result;
        /* ------------- 비즈니스 로직 구현 부 - 종료 ------------- */
    }

    @Bean
    @StepScope
    FlatFileItemReader<{DtoName}> {StepField}Reader(
            @Value("#{stepExecutionContext[runStartLine]}") int runStartLine,
            @Value("#{stepExecutionContext[runEndLine]}") int runEndLine) {
        log.debug("{StepField}Reader. runStartLine : {}, runEndLine : {}", runStartLine, runEndLine);
        FlatFileItemReader<{DtoName}> reader = BaseCsvFileReader.getBaseCsvFileReader({DtoName}.class, getParameter("readFilePath"));
        // BaseCsvFileReader 는 linesToSkip(1)로 만들어지지만 아래 setLinesToSkip 이 그 값을 대체한다.
        // 첫 줄이 헤더면 {HeaderLines} = 1, 헤더가 없으면 0.
        int lineToSkip = {HeaderLines};
        if (runStartLine > 0) {
            lineToSkip += runStartLine - 1;
        }
        reader.setLinesToSkip(lineToSkip);
        if (runEndLine > 0) {
            reader.setMaxItemCount(runEndLine - runStartLine + 1);
        }
        return reader;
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
                .<{DtoName}, {DbDtoName}>chunk(10, transactionManager)
                .reader({StepField}Reader(0, 0))
                .processor(super.baseStepProcessor())
                .writer({StepField}Writer())
                .build();
    }
}

package {PackagePath}.chunk.step;

import org.apache.ibatis.session.SqlSessionFactory;
import org.mybatis.spring.batch.MyBatisPagingItemReader;
import org.mybatis.spring.batch.builder.MyBatisPagingItemReaderBuilder;
import org.springframework.batch.item.file.FlatFileItemWriter;
import org.springframework.batch.core.Step;
import org.springframework.batch.core.configuration.annotation.StepScope;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.transaction.PlatformTransactionManager;

import {PackagePath}.model.dto.{DtoName};
import {DbDto};
import kr.co.openlabs.fico.framework.batch.chunk.BaseCsvFileWriter;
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
 * Reader: DB 조회({ReaderDatasource}) → Processor: execute() 변환 → Writer: CSV 파일(writeFilePath)
 *
 * [개발자 가이드]
 * - execute()에 업무 로직(변환/검증/필터링)을 구현한다.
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
public class {StepName} extends BaseChunk<{DbDtoName}, {DtoName}> {

    public static final String STEP_BEAN_NAME = "{StepName}" + DEFAULT_STEP_BEAN_POSTFIX;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    @Qualifier("{ReaderDatasource}SqlSessionFactory")
    private SqlSessionFactory readerSqlSessionFactory;

    /********** batch 전처리 **********/
    @Override
    public void preProcess() {
        log.debug("{StepName} beforeStep:{}", stepExecution);
    }

    /********** batch 후처리 **********/
    @Override
    public void postProcess() {
        log.debug("{StepName} afterStep:{}", stepExecution);
    }

    @Override
    public {DtoName} execute({DbDtoName} data) {
        /* ------------- 비즈니스 로직 구현 부 - 시작 ------------- */
        // TODO: {DbDtoName} -> {DtoName} 필드 매핑/변환 구현 (null 반환 시 해당 건 스킵)
        log.debug("processing data : {}", data);
        {DtoName} result = new {DtoName}();
        return result;
        /* ------------- 비즈니스 로직 구현 부 - 종료 ------------- */
    }

    @Bean
    @StepScope
    MyBatisPagingItemReader<{DbDtoName}> {StepField}Reader() {
        return new MyBatisPagingItemReaderBuilder<{DbDtoName}>()
                .pageSize(100)
                .sqlSessionFactory(readerSqlSessionFactory)
                .queryId("{ReaderQueryId}")
                .build();
    }

    @Bean
    @StepScope
    FlatFileItemWriter<{DtoName}> {StepField}Writer() {
        return BaseCsvFileWriter.getBaseCsvFileWriter({DtoName}.class, getParameter("writeFilePath"));
    }

    @Override
    @Bean(STEP_BEAN_NAME)
    public Step step() {
        return getStepBuilder(STEP_BEAN_NAME)
                .<{DbDtoName}, {DtoName}>chunk(10, transactionManager)
                .reader({StepField}Reader())
                .processor(super.baseStepProcessor())
                .writer({StepField}Writer())
                .build();
    }
}

package {PackagePath}.tasklet.step;

import org.apache.ibatis.session.SqlSession;
import org.springframework.batch.core.StepContribution;
import org.springframework.batch.core.configuration.annotation.StepScope;
import org.springframework.batch.core.scope.context.ChunkContext;
import org.springframework.batch.repeat.RepeatStatus;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import {PackagePath}.model.dto.{DtoName};
import {MapperInterface};
import kr.co.openlabs.fico.framework.batch.tasklet.FixedDataFileReadTasklet;
import kr.co.openlabs.fico.framework.constant.Constants;
import lombok.extern.slf4j.Slf4j;

/**
 * 제목 : {JobKoreanName} Tasklet
 *
 * @author {AuthorName}
 * @since {CurrentDate}
 *
 * <pre>{@code
 * 서비스아이디 : {TaskletName}
 * 서비스한글명 : {JobKoreanName} 태스크릿
 * 설 명 : {JobDescription}
 *
 * [처리 흐름]
 * execute(): 고정길이 파일(readFilePath) 읽기 시작
 *     ↓ (한 줄마다)
 * process(): {DtoName} → {MapperSimpleName}.{MapperMethod}() 저장
 *
 * [개발자 가이드]
 * - process()에 레코드별 변환/저장 로직을 구현한다.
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
@StepScope
@Service
public class {TaskletName} extends FixedDataFileReadTasklet<{DtoName}> {

    private final {MapperSimpleName} {MapperField};

    public {TaskletName}(@Qualifier("{Datasource}SqlSession") @Autowired SqlSession sqlSession) {
        this.{MapperField} = sqlSession.getMapper({MapperSimpleName}.class);
    }

    @Override
    public void preProcess() {
        log.debug("{TaskletName} beforeStep:{}", stepExecution);
    }

    @Override
    public void postProcess() {
        log.debug("{TaskletName} afterStep:{}", stepExecution);
    }

    @Override
    public RepeatStatus execute(StepContribution stepContribution, ChunkContext chunkContext) throws Exception {
        /* ------------- 비즈니스 로직 구현 부 - 시작 ------------- */
        // TODO: 파일 인코딩이 다르면 Constants 값을 바꾼다.
        startReadFile(getParameter("readFilePath"), Constants.CHARSET_UTF_8);
        return RepeatStatus.FINISHED;
        /* ------------- 비즈니스 로직 구현 부 - 종료 ------------- */
    }

    @Transactional(transactionManager = "{Datasource}TransactionManager")
    @Override
    public void process({DtoName} data) {
        /* ------------- 비즈니스 로직 구현 부 - 시작 ------------- */
        // TODO: {DtoName} -> Mapper 파라미터 변환 후 저장
        log.debug("process data : {}", data);
        {MapperField}.{MapperMethod}({MapperArgs});
        /* ------------- 비즈니스 로직 구현 부 - 종료 ------------- */
    }
}

package {PackagePath}.tasklet.step;

import java.util.List;

import org.apache.ibatis.session.SqlSession;
import org.springframework.batch.core.StepContribution;
import org.springframework.batch.core.configuration.annotation.StepScope;
import org.springframework.batch.core.scope.context.ChunkContext;
import org.springframework.batch.repeat.RepeatStatus;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import {MapperInterface};
import kr.co.openlabs.fico.framework.batch.tasklet.BaseTasklet;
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
 * execute(): {MapperSimpleName}.{MapperMethod}() 조회 → 결과 처리
 *
 * [개발자 가이드]
 * - 조회 조건과 결과 처리 로직을 execute()에 구현한다.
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
public class {TaskletName} extends BaseTasklet {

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

    @Transactional(transactionManager = "{Datasource}TransactionManager")
    @Override
    public RepeatStatus execute(StepContribution stepContribution, ChunkContext chunkContext) throws Exception {
        /* ------------- 비즈니스 로직 구현 부 - 시작 ------------- */
        // TODO: 조회 조건 구성 및 결과 처리 구현
        List<{ResultType}> rows = {MapperField}.{MapperMethod}({MapperArgs});
        log.debug("조회 건수 : {}", rows.size());
        return RepeatStatus.FINISHED;
        /* ------------- 비즈니스 로직 구현 부 - 종료 ------------- */
    }
}

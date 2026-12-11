package {PackagePath}.chunk.job;

import org.springframework.batch.core.Job;
import org.springframework.batch.core.Step;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import {PackagePath}.chunk.step.{StepName};
import kr.co.openlabs.fico.framework.batch.BaseJob;

/**
 * 제목 : {JobKoreanName} Job
 *
 * @author {AuthorName}
 * @since {CurrentDate}
 *
 * <pre>{@code
 * 서비스아이디 : {JobName}
 * 서비스한글명 : {JobKoreanName} 배치
 * 설 명 : {JobDescription}
 *
 * [Job 구성]
 * {JobName}
 * └── {StepName} (Chunk)
 *
 * [실행 방법]
 * java -jar {ModuleName}-batch.jar --spring.batch.job.name={JobName} --spring.profiles.active={Profile}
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
@Configuration
public class {JobName} extends BaseJob {
    public static final String JOB_NAME = "{JobName}";
    public static final String STEP_NAME = JOB_NAME + DEFAULT_STEP_POSTFIX;

    @Autowired
    @Qualifier({StepName}.STEP_BEAN_NAME)
    private Step {StepField};

    @Bean(JOB_NAME)
    @Override
    public Job job() {
        return getJob(JOB_NAME);
    }

    @Bean(STEP_NAME)
    @Override
    public Step step() {
        return {StepField};
    }
}

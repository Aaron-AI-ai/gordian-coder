package {PackagePath}.service;

import {PackagePath}.model.vo.{ServiceId}In;
import {PackagePath}.model.vo.{ServiceId}Out;
import kr.co.koscom.pb.framework.site.ext.daemon.PBDaemonService;
import kr.co.openlabs.fico.framework.extension.daemon.core.DaemonContext;
import kr.co.openlabs.fico.framework.extension.daemon.core.DaemonServiceResult;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 제목 : {ServiceKoreanName} 데몬 서비스
 *
 * @author {AuthorName}
 * @since {CurrentDate}
 *
 * <pre>{@code
 * 서비스아이디 : {ServiceId}Service
 * 서비스한글명 : {ServiceKoreanName} 데몬 서비스
 * 설 명 : {ServiceDescription}
 *
 * [고정길이 전문 구조]
 * - 입력: {ServiceId}In ({InBytes} bytes)
 * - 출력: {ServiceId}Out ({OutBytes} bytes)
 *
 * [설정 등록 가이드] application.yml 은 자동으로 수정하지 않습니다.
 * - daemon.queue.listeners[*].routing.services 에 "{ServiceId}": "{ServiceId}Service" 를 추가하세요.
 * - daemon.queue.enabled=true 인 프로파일에서만 이 서비스 빈이 생성됩니다.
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
@Service
@RequiredArgsConstructor
@ConditionalOnProperty(name = "daemon.queue.enabled", havingValue = "true")
public class {ServiceId}Service extends PBDaemonService<{ServiceId}In, {ServiceId}Out> {

    /**
     * {ServiceKoreanName}
     *
     * @param input   수신 전문 {@link {ServiceId}In}
     * @param context 데몬 실행 컨텍스트
     * @return {ServiceId}Out 처리 결과
     */
    @Override
    @Transactional
    protected DaemonServiceResult<{ServiceId}Out> doExecute({ServiceId}In input, DaemonContext context) {
        log.info("Executing {ServiceId}Service - executionId: {}, serviceId: {}",
                context.getExecutionId(), context.getServiceId());

        // TODO: 비즈니스 로직을 구현하세요.
        //  - 입력 검증 실패 시: return DaemonServiceResult.fail(context, "9999", "실패 사유");
        //  - 필요한 Mapper/BSM은 private final 필드로 선언하세요 (@RequiredArgsConstructor 주입).

        {ServiceId}Out output = new {ServiceId}Out();
        return DaemonServiceResult.success(context, output);
    }
}

package {PackagePath}.mapper;

import java.util.List;

import org.apache.ibatis.annotations.Mapper;

import kr.co.openlabs.fico.framework.model.PagingInfo;
import {PackagePath}.model.dto.{MethodName}Parameter;
import {PackagePath}.model.dto.{MethodName}Result;

/**
 * 제목 : {MapperKoreanName} Mapper
 *
 * @author FICO AI
 * @since {CurrentDate}
 *
 * <pre>{@code
 * 서비스아이디 : {EntityName}Mapper
 * 서비스한글명 : {MapperKoreanName} Mapper
 * 설 명 : {MapperDescription}
 *
 * =================================================================================================
 * <<< 프로그램 변경 정보 >>>
 * -------------------------------------------------------------------------------------------------
 * 변경 일자 : 변경자 : 변경 내역
 * -------------------------------------------------------------------------------------------------
 * {CurrentDate} : {AuthorName} : 프로그램 신규 작성
 * =================================================================================================
 * }</pre>
 */
@Mapper
public interface {EntityName}Mapper {

    /**
     * {QueryDescription}
     *
     * @param param {ParamDescription}
     * @param pagingInfo 페이징 정보
     * @return {ReturnDescription}
     */
    List<{MethodName}Result> {methodName}({MethodName}Parameter param, PagingInfo pagingInfo);

}

package {PackagePath}.mapper;

import org.apache.ibatis.annotations.Mapper;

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
     * @return {ReturnDescription}
     */
    {ReturnType} {methodName}({MethodName}Parameter param);

}

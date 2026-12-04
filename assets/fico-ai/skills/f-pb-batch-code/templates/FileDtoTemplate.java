package {PackagePath}.model.dto;

import kr.co.openlabs.fico.framework.internal.annotations.FixedData;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * 제목 : {JobKoreanName} 파일 레이아웃 DTO
 *
 * @author {AuthorName}
 * @since {CurrentDate}
 *
 * <pre>{@code
 * 서비스아이디 : {DtoName}
 * 서비스한글명 : {JobKoreanName} 파일 레코드
 * 설 명 : {JobName} 이 읽거나 쓰는 파일 한 줄(한 항목)의 레이아웃
 *
 * [작성 규칙]
 * - 필드는 레이아웃 순서대로 선언한다.
 * - 고정길이 파일이면 모든 필드에 @FixedData(길이)를 붙이고, CSV/JSON이면 @FixedData와 그 import를 뺀다.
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
@Data
@Builder
@AllArgsConstructor
@NoArgsConstructor
public class {DtoName} {
    /** {Description} */
    @FixedData({Length})
    private {JavaType} {FieldName};
}

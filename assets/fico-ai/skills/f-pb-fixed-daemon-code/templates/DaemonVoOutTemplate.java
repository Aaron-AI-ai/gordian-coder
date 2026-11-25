package {PackagePath}.model.vo;

import kr.co.openlabs.fico.framework.internal.annotations.FixedData;
import kr.co.openlabs.fico.framework.internal.annotations.FixedData.PAD_TYPE;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

/**
 * {ServiceKoreanName} 고정길이 출력 VO ({OutBytes} bytes)
 *
 * <pre>
 * [필드 구조]
 * - {FieldName} ({Length} bytes) : {Description}
 * - Total: {OutBytes} bytes
 * </pre>
 *
 * @author FICO AI
 * @since {CurrentDate}
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class {ServiceId}Out {

    /**
     * {Description}
     */
    @FixedData(length = {Length}, padType = PAD_TYPE.{PadType}, padChar = '{PadChar}')
    private {JavaType} {FieldName};
}

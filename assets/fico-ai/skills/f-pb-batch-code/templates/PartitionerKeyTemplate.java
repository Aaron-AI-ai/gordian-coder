package {PackagePath}.partition;

import java.util.HashMap;
import java.util.Map;

import org.springframework.batch.core.partition.support.Partitioner;
import org.springframework.batch.item.ExecutionContext;

import lombok.extern.slf4j.Slf4j;

/**
 * 제목 : {JobKoreanName} 병렬 파티셔너
 *
 * @author {AuthorName}
 * @since {CurrentDate}
 *
 * <pre>{@code
 * 서비스아이디 : {PartitionerName}
 * 서비스한글명 : {JobKoreanName} 병렬 처리 파티셔너
 * 설 명 : {JobDescription}
 *
 * [분할 알고리즘]
 * - totalCnt = end - start + 1
 * - limit = totalCnt / gridSize (나머지가 있으면 +1)
 * - 각 파티션 ExecutionContext에 runStartKey, runEndKey 설정
 *
 * [Worker Step 연동]
 * - @Value("#{stepExecutionContext[runStartKey]}"), @Value("#{stepExecutionContext[runEndKey]}")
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
public class {PartitionerName} implements Partitioner {
    public static final String RUN_START = "runStartKey";
    public static final String RUN_END = "runEndKey";

    private final long start;
    private final long end;

    public {PartitionerName}(long start, long end) {
        this.start = start;
        this.end = end;
    }

    @Override
    public Map<String, ExecutionContext> partition(int gridSize) {
        log.info("gridSize:{}, start:{}, end:{}", gridSize, start, end);
        Map<String, ExecutionContext> map = new HashMap<>();
        if (end <= 0) {
            log.warn("parallel batch 대상이 없습니다. parameter를 확인해주세요.[start:{}, end:{}]", start, end);
            return map;
        }
        int grid = Math.max(gridSize, 1);
        long totalCnt = end - start + 1;
        long limit = totalCnt / grid;
        if (totalCnt % grid > 0) {
            limit++;
        }
        long from = start;
        for (int i = 1; i <= grid && from <= end; i++) {
            long to = Math.min(from + limit - 1, end);
            ExecutionContext ctx = new ExecutionContext();
            ctx.putLong(RUN_START, from);
            ctx.putLong(RUN_END, to);
            map.put("partition_" + i, ctx);
            from = to + 1;
        }
        return map;
    }
}

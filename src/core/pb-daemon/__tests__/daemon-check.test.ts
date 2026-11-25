import { describe, expect, test } from "bun:test";
import { checkDaemon } from "../daemon-check";

const SERVICE_FILE = "d-daemon/src/main/java/x/daemon/service/SONAS003Service.java";
const IN_FILE = "d-daemon/src/main/java/x/daemon/model/vo/SONAS003In.java";

const GOOD_SERVICE = `package x.daemon.service;

import x.daemon.model.vo.SONAS003In;
import x.daemon.model.vo.SONAS003Out;
import kr.co.koscom.pb.framework.site.ext.daemon.PBDaemonService;
import kr.co.openlabs.fico.framework.extension.daemon.core.DaemonContext;
import kr.co.openlabs.fico.framework.extension.daemon.core.DaemonServiceResult;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 제목 : 체결 수신 데몬 서비스
 *
 * @author FICO AI
 * @since 2026.11.25
 */
@Slf4j
@Service
@RequiredArgsConstructor
@ConditionalOnProperty(name = "daemon.queue.enabled", havingValue = "true")
public class SONAS003Service extends PBDaemonService<SONAS003In, SONAS003Out> {

    @Override
    @Transactional
    protected DaemonServiceResult<SONAS003Out> doExecute(SONAS003In input, DaemonContext context) {
        log.info("Executing SONAS003Service - executionId: {}", context.getExecutionId());

        // TODO: 비즈니스 로직을 구현하세요.

        SONAS003Out output = new SONAS003Out();
        return DaemonServiceResult.success(context, output);
    }
}
`;

const GOOD_IN = `package x.daemon.model.vo;

import kr.co.openlabs.fico.framework.internal.annotations.FixedData;
import kr.co.openlabs.fico.framework.internal.annotations.FixedData.PAD_TYPE;
import kr.co.openlabs.fico.framework.internal.annotations.FixedList;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.List;

/**
 * 체결 수신 고정길이 입력 VO (25 bytes)
 *
 * @author FICO AI
 * @since 2026.11.25
 */
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class SONAS003In {

    /**
     * 계좌번호
     */
    @FixedData(length = 10, padType = PAD_TYPE.RIGHT)
    private String accountNo;

    /**
     * 체결 목록
     */
    @FixedList(size = 3)
    private List<SONAS003Item> items;

    @Data
    @Builder
    @AllArgsConstructor
    @NoArgsConstructor
    public static class SONAS003Item {

        /**
         * 체결번호
         */
        @FixedData(length = 5, padType = PAD_TYPE.LEFT, padChar = '0')
        private String execNo;
    }
}
`;

const service = (source: string) => checkDaemon(SERVICE_FILE, source, "SONAS003").problems;
const vo = (source: string) => checkDaemon(IN_FILE, source, "SONAS003").problems;
const joined = (problems: string[]) => problems.join("\n");

describe("daemon service", () => {
  test("good service passes", () => {
    expect(service(GOOD_SERVICE)).toEqual([]);
  });

  test("Void output is refused", () => {
    const out = service(GOOD_SERVICE.replace("PBDaemonService<SONAS003In, SONAS003Out>", "PBDaemonService<SONAS003In, Void>"));
    expect(joined(out)).toContain("PBDaemonService<SONAS003In, SONAS003Out>");
  });

  test("missing @ConditionalOnProperty", () => {
    const out = service(GOOD_SERVICE.replace(/@ConditionalOnProperty\(.*\)\n/, ""));
    expect(joined(out)).toContain("@ConditionalOnProperty");
  });

  test("wrong havingValue", () => {
    expect(joined(service(GOOD_SERVICE.replace('havingValue = "true"', 'havingValue = "false"')))).toContain("havingValue");
  });

  test("doExecute without @Transactional", () => {
    expect(joined(service(GOOD_SERVICE.replace("    @Transactional\n", "")))).toContain("@Transactional");
  });

  test("public doExecute", () => {
    expect(joined(service(GOOD_SERVICE.replace("protected DaemonServiceResult", "public DaemonServiceResult")))).toContain("protected");
  });

  test("wrong return type", () => {
    expect(joined(service(GOOD_SERVICE.replace("protected DaemonServiceResult<SONAS003Out>", "protected DaemonServiceResult<Void>")))).toContain(
      "DaemonServiceResult<SONAS003Out>",
    );
  });

  test("no TODO", () => {
    expect(joined(service(GOOD_SERVICE.replace("// TODO: 비즈니스 로직을 구현하세요.", "")))).toContain("TODO");
  });

  test("a TODO only in the class Javadoc does not count", () => {
    const moved = GOOD_SERVICE.replace("// TODO: 비즈니스 로직을 구현하세요.", "").replace(" * @author FICO AI", " * TODO later\n * @author FICO AI");
    expect(joined(service(moved))).toContain("TODO");
  });

  test("missing import", () => {
    expect(joined(service(GOOD_SERVICE.replace("import org.springframework.transaction.annotation.Transactional;\n", "")))).toContain(
      "import for Transactional",
    );
  });

  test("unparsable new service", () => {
    expect(joined(service("class {"))).toContain("does not parse as Java");
  });
});

describe("daemon VO", () => {
  test("good VO with a nested list passes, without @Schema", () => {
    expect(vo(GOOD_IN)).toEqual([]);
  });

  test("online Inner wrapper is refused", () => {
    const wrapped = GOOD_IN.replace(
      "    /**\n     * 계좌번호",
      "    @FixedVo\n    private Inner inner;\n\n    @Data\n    @Builder\n    @AllArgsConstructor\n    @NoArgsConstructor\n    public static class Inner {\n        @FixedData(length = 1, padType = PAD_TYPE.RIGHT)\n        private String a;\n    }\n\n    /**\n     * 계좌번호",
    );
    expect(joined(vo(wrapped))).toContain("Inner wrapper");
  });

  test("field without a fixed annotation", () => {
    expect(joined(vo(GOOD_IN.replace("    @FixedData(length = 10, padType = PAD_TYPE.RIGHT)\n", "")))).toContain(
      "exactly one of @FixedData, @FixedVo, @FixedList",
    );
  });

  test("missing @Data on the VO", () => {
    expect(joined(vo(GOOD_IN.replace("@Data\n@Builder\n@NoArgsConstructor", "@Builder\n@NoArgsConstructor")))).toContain("@Data");
  });

  test("other files are ignored", () => {
    expect(checkDaemon("d/README.md", "x", "SONAS003").problems).toEqual([]);
  });
});

describe("shipped templates", () => {
  const fs = require("node:fs") as typeof import("node:fs");
  const dir = `${import.meta.dir}/../../../../assets/fico-ai/skills/f-pb-fixed-daemon-code/templates`;
  const fill = (name: string) =>
    fs
      .readFileSync(`${dir}/${name}`, "utf-8")
      .replaceAll("{PackagePath}", "x.daemon")
      .replaceAll("{ServiceId}{FieldName}", "SONAS003Item")
      .replaceAll("{ServiceId}", "SONAS003")
      .replaceAll("{JavaType}", "String")
      .replaceAll("{PadType}", "RIGHT")
      .replaceAll("{PadChar}", " ")
      .replace(/\{(FieldName)\}/g, () => `f${Math.random().toString(36).slice(2, 8)}`)
      .replace(/\{(Length|Size|InBytes|OutBytes)\}/g, "1")
      .replace(/\{\w+\}/g, "x");

  test.each([
    ["DaemonServiceTemplate.java", "service/SONAS003Service.java"],
    ["DaemonVoInTemplate.java", "model/vo/SONAS003In.java"],
    ["DaemonVoOutTemplate.java", "model/vo/SONAS003Out.java"],
    ["DaemonVoInNestedTemplate.java", "model/vo/SONAS003In.java"],
    ["DaemonVoOutNestedTemplate.java", "model/vo/SONAS003Out.java"],
  ])("%s filled in passes", (template, file) => {
    expect(checkDaemon(`d/${file}`, fill(template), "SONAS003").problems).toEqual([]);
  });
});

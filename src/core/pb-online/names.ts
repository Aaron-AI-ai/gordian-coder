/** Shared by the plugin workflow and `gdc fico-init`/`fico-check`; kept apart so gdc does not bundle the Java parser. */
export const SKILL_NAME = "f-pb-fixed-online-code";
/** Old installed skill directories `gdc fico-init` removes. */
export const RETIRED_SKILL_NAMES: readonly string[] = ["pb-fixed-online-code", "f-unit-test-req", "f-pb-fixed-daemon-code"];
export const MCP_SERVER = "fico-mcp";
export const DAEMON_SKILL_NAME = "f-pb-daemon-code";
export const UNIT_TEST_SKILL_NAME = "f-unit-test-code";
export const UNIT_TEST_ANALYSIS_SKILL_NAME = "f-unittest-analysis";
export const SQL_SKILL_NAME = "f-sql-query-gen";
export const MAPPER_SKILL_NAME = "f-db-access-mapper-gen";
export const BATCH_SKILL_NAME = "f-pb-batch-code";
export const UTILS_GUIDE_SKILL_NAME = "f-pb-utils-guide";
export const GIT_SKILL_NAME = "f-git-workflow";
export const SQL_WIKI_SKILL_NAME = "f-sql-wiki";
export const SQL_BY_WIKI_SKILL_NAME = "f-sql-query-by-wiki";
export const SKILL_NAMES: readonly string[] = [SKILL_NAME, DAEMON_SKILL_NAME, UNIT_TEST_SKILL_NAME, UNIT_TEST_ANALYSIS_SKILL_NAME, SQL_SKILL_NAME, MAPPER_SKILL_NAME, BATCH_SKILL_NAME, UTILS_GUIDE_SKILL_NAME, GIT_SKILL_NAME, SQL_WIKI_SKILL_NAME, SQL_BY_WIKI_SKILL_NAME];

---
name: f-pb-fixed-daemon-code
description: 'Scaffolds the Service and Input/Output VO classes for a new fixed-text queue daemon service in the FICO PB framework, given a program ID. TRIGGER when user asks to generate daemon code for a specific program ID in Korean or English (e.g. XXXX 데몬 코드 생성해줘, XXXX 데몬 서비스 만들어줘, generate daemon code for XXXX). DO NOT TRIGGER when user asks about online (Controller) code, SQL queries, Mapper code, or non-daemon tasks.'
---

# f-pb-fixed-daemon-code

Generates `{ServiceId}In`, `{ServiceId}Out` and `{ServiceId}Service` for a new fixed-text **queue** daemon service.
The business logic is left as a TODO for the developer.

This skill does NOT:
- generate DB Access Layer (Mapper) code,
- create or modify `application.yml` (the queue routing is only described as a guide),
- modify existing files (it only creates new ones).

### Input Requirements
- **Service ID**: The unique identifier for the daemon service

## Steps

### 1. Read the Daemon Code Rules
1. Read the rule files:
   - `docs/pb-daemon-vo-rule.md`
   - `docs/pb-daemon-service-rule.md`
   - `docs/daemon-project-context.md` (an EXAMPLE project: take the real package and paths from this project)
   - `rules/pb-comment-template.md`

### 2. Gathering Prerequisites for Development
1. **IMPORTANT: Replace the placeholders with actual values**
   - Before calling MCP, you MUST replace `{group_name}` and `{program_id}` with real values.
   - DO NOT use the literal strings `{group_name}` / `{program_id}` in the URI.
   - If the group name is not given by the user, look the program up in `fico://all-programs` to find the group it belongs to.
2. Retrieve the spec from the FICO MCP server using `fico://program-detail/{group_name}/{program_id}`.
   - If the fetch fails or the program is not found, tell the user the error and STOP.
   - **If `inputMessage.fields` or `outputMessage.fields` is empty, STOP: tell the user to register the input/output message fields in FICO Admin first (입출력 전문 정보를 FICO Admin에 먼저 등록해 주세요). Never fall back to `Void` or invent fields.**
3. Extract the service Korean name, description and the input/output fields.

### 3. Locate the Target Files
1. Find the module whose name ends with `-daemon` and derive its base package from the existing classes.
2. Target files:
   - `{daemon module}/src/main/java/{package path}/model/vo/{ServiceId}In.java`
   - `{daemon module}/src/main/java/{package path}/model/vo/{ServiceId}Out.java`
   - `{daemon module}/src/main/java/{package path}/service/{ServiceId}Service.java`
3. **If any of the three files already exists, tell the user which ones and STOP.** This skill only creates new files.

### 4. Retrieve Code Templates

| Template | When to Use |
|----------|-------------|
| `templates/DaemonServiceTemplate.java` | The Service class (always) |
| `templates/DaemonVoInTemplate.java` | Input VO with PLAIN fields only |
| `templates/DaemonVoOutTemplate.java` | Output VO with PLAIN fields only |
| `templates/DaemonVoInNestedTemplate.java` | Input VO containing OBJECT or LIST fields |
| `templates/DaemonVoOutNestedTemplate.java` | Output VO containing OBJECT or LIST fields |

### 5. Generate Code
1. Generate the three files from the templates and rules. Replace every placeholder.
2. Leave the business logic as the template's TODO comment.

### 6. Code Verification
1. Read and apply `docs/pb-daemon-verification-rule.md`.
2. Tell the user the `application.yml` registration guide (from the Service comment); do not edit `application.yml`.

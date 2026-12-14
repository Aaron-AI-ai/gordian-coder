---
name: f-pb-batch-code
description: 'Scaffolds a new FICO PB Spring Batch job (Job + Step, plus a file layout DTO and a Partitioner when needed) in the -batch module: chunk DB→DB, CSV→DB, DB→CSV, fixed-length file→DB, JSON→DB, parallel (partition) variants, and tasklet fixed-length file→DB or DB select. TRIGGER when user asks to generate batch code or a batch job in Korean or English (e.g. 배치 코드 만들어줘, CSV 파일을 DB에 적재하는 배치, 고정길이 파일 병렬 배치, generate a batch job that copies table A to B). DO NOT TRIGGER for online (Controller) code, daemon services, SQL queries or Mapper/DTO generation.'
---

# f-pb-batch-code

Generates the skeleton of a new batch job in the `-batch` module. The Job and its Step are always generated together.
The business logic is left as a TODO for the developer.

This skill does NOT:
- generate Mapper interfaces, Mapper XML or DB DTOs (use `/f-db-access-mapper-gen` first),
- create or modify `application.yml` or any existing file (it only creates new ones).

## Cases (the `case` keyword)

| Keyword | Style | Reader → Writer | Parallel allowed |
|---|---|---|---|
| `chunk-db-to-db` | Chunk | DB → DB | yes |
| `chunk-csv-to-db` | Chunk | CSV file → DB | yes |
| `chunk-db-to-csv` | Chunk | DB → CSV file | no |
| `chunk-fixed-to-db` | Chunk | fixed-length file → DB | yes |
| `chunk-json-to-db` | Chunk | JSON file → DB | yes |
| `tasklet-fixed-to-db` | Tasklet | fixed-length file → DB (Mapper call) | no |
| `tasklet-select-db` | Tasklet | DB select (Mapper call) | no |

Parallel (`parallel: true`) is only for chunk cases whose writer is the DB.

## Inputs

| Input | When | Source |
|---|---|---|
| Job name (`{JobName}`, ends with `Job`) | always | user only — ask if missing, never invent |
| Case keyword | always | keyword, or decided from the request with `docs/case-selection.md`; ask when unclear |
| Parallel | optional | user |
| Reader query ID / writer statement ID (`{namespace}.{id}`) | chunk cases reading / writing the DB | user, or chosen by the user from the project's Mapper XML |
| Mapper method (`{MapperInterface}.{method}`) | tasklet cases | user, or chosen from the project's Mapper interfaces |
| DB DTO (fully qualified) | chunk cases touching the DB | the type the chosen query uses |
| Reader / writer datasource (`primary` or `secondary`) | DB cases | user; default `primary` |
| File layout (DTO name, fields) or a layout file path | cases with a file | user, or read from the given layout file (`docs/pb-batch-dto-rule.md`) |

## Steps

### 1. Read the rules
- `docs/batch-project-context.md` (an EXAMPLE project: take the real package and paths from this project)
- `docs/case-selection.md`
- `docs/pb-batch-job-rule.md`, and by case `docs/pb-batch-chunk-step-rule.md` or `docs/pb-batch-tasklet-rule.md`
- `docs/pb-batch-partition-rule.md` when parallel
- `docs/pb-batch-dto-rule.md` when a file is involved
- `rules/pb-comment-template.md`

### 2. Decide the case, the names and the Mapper
1. Map the request to one case keyword. If it fits more than one or none, show the candidates and ask; stop until the user answers.
2. If no Job name was given, ask; stop until the user answers.
3. Find the module ending in `-batch` and its base package.
4. If no query ID / Mapper method was given, list the candidates from the project's `*Mapper.java` and `mapper/**/*.xml` and let the user choose. If nothing fits, tell the user to create it first with `/f-db-access-mapper-gen` and stop.
5. For a file case, read the layout file if one was given, otherwise ask the user for the fields.

### 3. Target files
See `docs/batch-project-context.md` for the layout. If any target file already exists, tell the user which and stop.

### 4. Templates

| Template | When |
|---|---|
| `templates/ChunkJobTemplate.java` | every chunk case |
| `templates/ChunkDbToDbStepTemplate.java` | `chunk-db-to-db` |
| `templates/ChunkCsvToDbStepTemplate.java` | `chunk-csv-to-db` |
| `templates/ChunkDbToCsvStepTemplate.java` | `chunk-db-to-csv` |
| `templates/ChunkFixedToDbStepTemplate.java` | `chunk-fixed-to-db` |
| `templates/ChunkJsonToDbStepTemplate.java` | `chunk-json-to-db` |
| `templates/ParallelJobTemplate.java` | parallel |
| `templates/PartitionerLineTemplate.java` | parallel, file reader (CSV / fixed / JSON) |
| `templates/PartitionerKeyTemplate.java` | parallel, DB reader |
| `templates/TaskletJobTemplate.java` | every tasklet case |
| `templates/TaskletFixedToDbTemplate.java` | `tasklet-fixed-to-db` |
| `templates/TaskletSelectDbTemplate.java` | `tasklet-select-db` |
| `templates/FileDtoTemplate.java` | every case with a file |

### 5. Generate
Generate the files from the templates and rules, replacing every `{Placeholder}`. Leave the business logic as the template's TODO.

### 6. Verify
Apply `docs/pb-batch-verification-rule.md`. Tell the user how to run the job (`--spring.batch.job.name={JobName}`) and, when parallel, the job parameters.

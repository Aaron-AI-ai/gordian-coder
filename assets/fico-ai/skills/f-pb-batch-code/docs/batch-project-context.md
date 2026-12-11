---
paths:
  - "*-batch/src/**"
---

# Project Context (batch module) — EXAMPLE

> This is an EXAMPLE layout. `{...}` are placeholders: take the real module, package and paths from the current project. Never copy a value from this file.

## Base Package
`{PackagePath}` — the `-batch` module's base package, found in the current project (e.g. `{basePackage}.batch`).
`{PackageDir}` is `{PackagePath}` with `.` replaced by `/`.

## Package Structure
```
{module}-batch/src/main/java/{PackageDir}/
├── chunk/job/          # Chunk Jobs           ({JobName}.java)
├── chunk/step/         # Chunk Steps          ({StepName}.java)
├── partition/job/      # Parallel Jobs        (Parallel{JobName}.java)
├── partition/          # Partitioners         (Parallel{JobBase}Partitioner.java)
├── tasklet/job/        # Tasklet Jobs         ({JobName}.java)
├── tasklet/step/       # Tasklets             ({TaskletName}.java)
├── model/dto/          # DTOs (file layout DTOs created here: {DtoName}.java)
└── mapper/             # MyBatis Mapper interfaces (not generated here)
{module}-batch/src/main/resources/mapper/{dbms}/**/*.xml   # Mapper XML per DBMS (not generated here)
```

## Names
- `{JobBase}` = `{JobName}` without the trailing `Job` (`TradeBackupJob` → `TradeBackup`).
- `{StepName}` = `{JobBase}Step`.
- `{TaskletName}` = `{JobBase}` + `Tasklet`, unless `{JobBase}` already ends with `Tasklet` (`LoadTaskletJob` → `LoadTasklet`).
- Parallel Job: `Parallel{JobName}`. Partitioner: `Parallel{JobBase}Partitioner`.

## Files per case

| Case | Files |
|---|---|
| chunk | `chunk/job/{JobName}.java`, `chunk/step/{StepName}.java` (+ `model/dto/{DtoName}.java` with a file) |
| chunk + parallel | the above + `partition/job/Parallel{JobName}.java`, `partition/Parallel{JobBase}Partitioner.java` |
| tasklet | `tasklet/job/{JobName}.java`, `tasklet/step/{TaskletName}.java` (+ `model/dto/{DtoName}.java` for fixed-length) |

## Datasources
`{Datasource}` is `primary` or `secondary`; the beans are `{Datasource}SqlSessionFactory`, `{Datasource}SqlSession`, `{Datasource}TransactionManager`.

## Running
```
java -jar {module}-batch.jar --spring.batch.job.name={JobName} --spring.profiles.active={profile}
```

# Choosing the case from a natural-language request

Decide three things: **where the data comes from**, **where it goes**, and **chunk or tasklet**.

| Request mentions | Means |
|---|---|
| 테이블, DB, 조회, 이관, 복제, 백업, 마이그레이션 | DB |
| CSV, 콤마, 구분자 파일 | CSV file |
| 고정길이, 전문 파일, fixed, 바이트 길이 | fixed-length file |
| JSON | JSON file |
| 대량, 건수가 많음, 부분 커밋, 재시작 | chunk |
| 단순, 한 번에, 조회만, 소량, tasklet | tasklet |
| 병렬, 동시에, 분할, 파티션, 빠르게 | parallel |

| Source → target | Chunk | Tasklet |
|---|---|---|
| DB → DB | `chunk-db-to-db` | — |
| CSV → DB | `chunk-csv-to-db` | — |
| DB → CSV | `chunk-db-to-csv` | — |
| fixed → DB | `chunk-fixed-to-db` | `tasklet-fixed-to-db` |
| JSON → DB | `chunk-json-to-db` | — |
| DB select only | — | `tasklet-select-db` |

Rules:
- When chunk vs tasklet is not said and both exist (fixed → DB), **ask**: "대량 데이터를 chunk 단위로 커밋할까요(chunk), 단순 1회 처리할까요(tasklet)?"
- When the source or the target is not said, **ask**. Never assume DB.
- Parallel only when the writer is the DB (`chunk-db-to-db`, `chunk-csv-to-db`, `chunk-fixed-to-db`, `chunk-json-to-db`). If the user asks for parallel DB → CSV, say it is not supported and ask whether to generate it without parallel.
- A request outside this table (e.g. CSV → JSON, DB → fixed file) is not supported: say so and list the supported cases.

Example questions:
- "파일 형식이 CSV인가요, 고정길이인가요, JSON인가요?"
- "읽어 온 데이터를 저장할 대상 테이블(Mapper insert)을 알려주세요."

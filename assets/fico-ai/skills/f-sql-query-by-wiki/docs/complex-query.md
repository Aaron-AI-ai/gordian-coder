# Complex queries

Use the found SQL's form first. This page is for what it does not show.

| Need | Rule |
|---|---|
| Join | Join on the whole key. A lookup that may be missing (a name, an optional detail) is a `LEFT JOIN`, and its filter goes in `ON`, not in `WHERE`. |
| One-to-many + aggregate | Aggregate the many side in a subquery first, then join. Joining two many sides multiplies the sums. |
| Aggregate | Every selected column is in `GROUP BY` or in an aggregate. `COALESCE(SUM(x), 0)` when no row must read as 0. |
| Exists / not exists | `NOT EXISTS`, not `NOT IN`, when the subquery column can be NULL. |
| Latest row per key | `ROW_NUMBER() OVER (PARTITION BY key ORDER BY dt DESC)` in a subquery, `= 1` outside. |

## Paging

Always `ORDER BY` a unique key.

| | PostgreSQL | Oracle |
|---|---|---|
| Offset | `LIMIT #{pageSize} OFFSET #{offset}` | `OFFSET #{offset} ROWS FETCH NEXT #{pageSize} ROWS ONLY` (12c or later) |
| Continue from the last key (연속조회) | `AND (A, B) > (#{a}, #{b})` | `AND (A > #{a} OR (A = #{a} AND B > #{b}))` |

## Hierarchy

PostgreSQL uses `WITH RECURSIVE` and needs a depth limit or a visited check when the data can loop. Oracle uses `CONNECT BY NOCYCLE PRIOR`.

## MERGE

- Plan it as `merge`. On PostgreSQL write `INSERT ... ON CONFLICT (<primary key>) DO UPDATE SET col = EXCLUDED.col`: it works on every version, `MERGE` only from 15. Use `MERGE` there only when the user asks for that keyword and the database accepts it; when it answers `syntax error at or near "MERGE"`, submit the `ON CONFLICT` form instead and tell the user why.
- `ON` names the whole primary key. Never update a column that is in `ON`.
- Oracle's source without a table is `USING (SELECT #{a} A FROM DUAL) S`.

## Oracle and PostgreSQL

| PostgreSQL | Oracle |
|---|---|
| `COALESCE` | `NVL` |
| `CURRENT_TIMESTAMP` | `SYSTIMESTAMP` |
| `' '::CHAR(8)` | `CAST(' ' AS CHAR(8))` |
| `STRING_AGG(x, ',')` | `LISTAGG(x, ',') WITHIN GROUP (ORDER BY x)` |
| `''` is not NULL | `''` is NULL |

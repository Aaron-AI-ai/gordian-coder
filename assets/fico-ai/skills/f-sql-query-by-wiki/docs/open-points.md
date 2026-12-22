# 확인할 기준

A request rarely says everything that decides the result. Go through the rows that fit the query while planning. For each one, look in this order: the request, the schema, the found SQL.

- The request settles it: follow it, no question.
- Only the found SQL settles it: follow it and list it, because the user may not know that SQL.
- Nothing settles it, and another answer gives other rows or values: list it with your choice.
- Another answer changes nothing here, or you can look it up yourself: leave it out.

List at most 7, the ones that change the result most first. Never decide one silently. One row is always there: blank and NULL (below).

## Blank and NULL (always a row)

This project often turns blank and NULL into `' '`, so its SQL matches and returns blank keys:

- a key parameter: `COL = COALESCE(NULLIF(RTRIM(#{p}), ''), ' '::CHAR(n))`, so a blank or NULL parameter finds the rows whose key is blank, instead of no row;
- an output column, often from a LEFT JOIN: `COALESCE(NULLIF(B.NM, ''), ' '::CHAR(n))`, so a missing name comes back as `' '`, not NULL; a count or an amount as 0.

Follow the found SQL when it does one of these. Otherwise keep blank and NULL as they are, and offer the conversion in the row: per key parameter and per output column that can be missing, what your plan does and what differs otherwise.

## Code values

Every code value the plan compares with (`'03'`, `'0'`, `'Y'`) comes from the request, the found SQL, the column comment or the sample rows of the schema. Look at the sample rows before writing one: a flag stored as `'0'`/`'1'` is not `'N'`/`'Y'`. The plugin refuses a plan with a code value none of these gives, unless the value is in the open points as your guess.

## Reading

| Point | What differs |
|---|---|
| Continue key (연속키) | Is it the last row already read (`>`) or the first row to read next (`>=`)? The wrong one loses or repeats a row. What is sent on the first call: blank, `'0'`, NULL? A key column that also has a search condition needs its own parameter for each. |
| Page size | How many rows, or no limit? One more row to know that there is a next page? |
| LIKE | Does the caller send the `%`, or does the SQL add it? Front match, or anywhere? |
| Empty parameter | Blank or NULL: no condition (all rows), no row, or the rows whose key is blank (`' '`)? |
| Code or type parameter (조회구분) | What does each value do, and what happens on a value nobody defined: no row, or like the default? |
| Range | Are both ends included? A date against a timestamp column: is the end day included to its last moment? |
| Rows left out on purpose | The found SQL leaves out closed, cancelled, destroyed or deleted rows (폐쇄, 해지, 파기, 삭제) and the request does not mention them: leave them out too? |
| Valid period | Which date must be inside start and end: today, the business date (영업일), a parameter? Is the end date itself still valid? |
| Similar columns | Several columns fit the word (`BRN_NM` and `HANGL_BRN_NM`; order, contract and settlement date; balance and available amount): which one? Name them. |
| Output | Which columns, when the request names none? Aliases, when an existing screen or DTO reads them. |
| No matching row in a joined table | Keep the row with a blank, or drop it? |
| Several matching rows | A join that is not on the whole key: every row, the latest one, or one summed row? |
| One result expected | Several rows can match: which one wins, by which order? |
| Order | None given, or ties: which key? Where do NULLs go? |
| Personal data | Resident number, account password, phone: decrypted, masked, or not returned? |

## Aggregates, sets and hierarchies

| Point | What differs |
|---|---|
| Groups without rows | Shown with 0, or not shown? |
| What is counted | Rows or distinct keys? Do rows with quantity 0 count? |
| Amounts | Unit, currency, rounding or truncation, and at which step. A denominator of 0. |
| `UNION` or `UNION ALL` | Are equal rows shown once or each time? |
| Hierarchy | Up or down, with or without the starting row, how deep, and which row is the top? |

## Writing

| Point | What differs |
|---|---|
| INSERT, key exists | Error, update, or ignore? |
| INSERT, columns not given | NULL, the column default, or a fixed value? A `NOT NULL` column without a value always needs an answer. |
| UPDATE or DELETE, how many rows | One row by its whole key, or every row that matches? Say so when the condition is not the whole key. |
| UPDATE, blank parameter | Overwrite with blank, or keep the old value? |
| State before the change | Only rows in a certain state (e.g. not closed), or any? |
| New value | Set to the parameter, or add to the current value? |
| DELETE | Remove the row, or set a status or delete flag, when the table has one? |
| MERGE | Which columns change when the row exists? |
| Change history columns | Registration or change time, user, program: from a parameter or the database clock? Tables that have them almost always need them filled. |
| Lock | Will the caller read and then update: `FOR UPDATE`? |

## How to show them

End the plan with this section, in the reply and in the `note`:

```markdown
## 확인할 기준
| 번호 | 기준 | 이 계획의 선택 | 다르게 하면 |
|---|---|---|---|
| 1 | 연속키 | 다음에 읽을 첫 행 (`>=`), 참고 SQL과 같음 | 마지막으로 읽은 행이면 `>` |
| 2 | LIKE의 `%` | 호출하는 쪽이 붙여 넘김 | SQL이 붙이면 `\|\| '%'` |

바꿀 것이 있으면 번호와 함께 알려주세요. 없으면 승인해 주세요.
```

Choose what the found SQL does; without one, choose what loses the fewest rows in a query, and what touches the fewest rows in a change. When nothing is open, write `## 확인할 기준` and `없음`.

Two things cannot be a choice of yours. Ask, END YOUR TURN and submit no plan: a code value whose meaning nobody states, and a `NOT NULL` column nobody gives a value for.

When the user answers, change the plan and submit the new `note`; an answer that only approves needs no new plan.

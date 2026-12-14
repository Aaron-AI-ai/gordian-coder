---
name: f-pb-utils-guide
description: Helps developers reuse the Util functions the FICO framework already ships — by looking them up in the fico-mcp Util catalog (fico://utils) — instead of reimplementing them, whenever they are writing or modifying Java business code (Service, Controller, Mapper, Batch) on a FICO-based project. Trigger this skill the moment the code in front of you involves — or is about to involve — date/time conversion, string validation/masking/padding, number formatting/rounding, currency comma formatting, object mapping (DTO↔Entity, snake_case↔camelCase), fixed-length message (de)serialization, encryption/hashing, compression, Spring Bean lookup, request/thread-scope data, common response construction (CommonResponse), i18n message lookup, GUID/TraceId generation, or environment detection. Also trigger it when the user mentions "fico util", "공통 함수", "framework helpers", or specific classes like "DateUtils / StringUtils". Apply it proactively the moment a developer looks like they are about to roll their own version of any capability above. The /f-pb-utils-guide command answers a question about these Utils, and the plugin checks every cited function against what fico-mcp returned.

---

# FICO Framework Util Usage Guide (fico-mcp)

This skill helps you reuse the Util functions the FICO framework already provides whenever you are writing or modifying Java business code on a FICO-based project. Reimplementing the same capability by hand breaks project-wide consistency and bypasses the guarantees the framework already gives you — multi-byte (EUC-KR/UTF-8) handling, fixed-length message compatibility, exception wrapping, locale resolution, and so on. **The rule of thumb: first check whether a Util exists, and only write your own when none does.**

## Where the Util Information Lives — fico-mcp

The Util catalog is served by the `fico-mcp` server (FICO WebAdmin underneath), not by files in this skill. Read it with `read_mcp_resource` (server `fico-mcp`). Two views:

| View | Resource | Use it to |
|---|---|---|
| **Util list** | `fico://utils/{keyword}` | find candidate functions: the keyword is matched against function names and descriptions (e.g. `fico://utils/mask`, `fico://utils/comma`, `fico://utils/Between`) |
| | `fico://utils` | the whole list, when you need an overview or keywords found nothing |
| **How to use a class** | `fico://utils/class/{ClassName}` | every function of one class (e.g. `fico://utils/class/DateUtils`) with its signature, import and description |

Each row has:

- `className`, `methodName`
- `importInfo`: the FQCN to `import`
- `signature`: parameter **names only**, no types
- `description`: the Javadoc, often with an example and `@param`/`@return`/`@throws`

Overloads appear as separate rows.

Rules:

- Replace every `{placeholder}` with a real value; never send braces.
- If a read fails (an `error` key, `success: false`, 401), tell the user the error and stop. Never fall back to memory.
- An empty `data` list means the catalog has nothing for that keyword or class. Try two or three other English keywords before concluding that no Util exists.
- The signature has no types. Take types and null/empty behaviour only from the description. When the description does not say, write "not documented" instead of guessing.

## /f-pb-utils-guide (question and answer)

When the user runs `/f-pb-utils-guide <question>`, the plugin enforces one `answer` stage:

- Only read: write, edit, apply_patch, bash and task are rejected. Nothing is saved; the answer is your reply.
- Search with `fico://utils/{keyword}`, then read `fico://utils/class/{ClassName}` for every class you will recommend.
- Write the answer in your reply: function, signature, import, documented behaviour, call example.
- Call `f_pb_utils_guide_stage` with:
  - `stage` = `answer`
  - `note` = the answer
  - `functions` = `[{class, method}]` of every recommended function (empty when no Util fits)
- The plugin refuses a function that fico-mcp did not return in this session, and refuses any answer before a successful Util lookup. On success it closes the workflow.

## 🔑 First Principle — Prefer FICO Utils Over Java / Spring Built-ins

The moment you are about to `import` or call a util from `java.util.UUID`, `java.text.SimpleDateFormat`, `java.time.LocalDate`, `java.security.MessageDigest`, `javax.crypto.Cipher`, `String.format("%,d", …)`, `org.apache.commons.lang3.StringUtils`, `org.springframework.util.StringUtils`, `org.springframework.beans.BeanUtils`, `org.modelmapper.ModelMapper`, `org.springframework.context.MessageSource`, or any similar **Java standard / Spring / Commons utility**, stop and first check whether the FICO framework — via the fico-mcp Util catalog — provides an equivalent. If it does, **the FICO version is the one to use**; fall back to the standard library only when there is no FICO counterpart.

Why this rule is non-negotiable:

- **Convention consistency** — The same capability should be invoked through the same function across the codebase. This keeps code review, static analysis, and large-scale refactors tractable.
- **Multi-byte (EUC-KR/UTF-8) and fixed-length compatibility** — Standard-library calls force the caller to handle 3-byte Hangul, byte boundaries, and fixed-length padding by hand. FICO Utils have already solved those problems.
- **Exception wrapping** — Runtime exceptions inside the Utils are consistently re-thrown as `CommonException`. Calling the standard library directly bypasses this and breaks the global error contract.
- **Locale and DB-driven messages** — Calling `MessageSource` directly skips the project's i18n / `COM_MSG` integration. Going through `MessageUtils` keeps it intact.
- **Encryption keys and algorithms** — Using `MessageDigest`/`Cipher` directly leaks the choice of salt, IV, algorithm, and padding to each caller. `EncryptUtils` enforces a single framework-wide configuration.

Common substitutions — if you were about to reach for the left column, look at the right column first:

| What you were about to use (Std / Spring / Commons) | FICO Util to check first |
|---|---|
| `java.util.UUID.randomUUID()` (transaction / request IDs) | `CommonUtils.generateGuid(prefix)` |
| `new SimpleDateFormat("yyyyMMdd").format(...)`, `DateTimeFormatter` | `DateUtils.getCurrentDate()`, `DateUtils.setDateFormat(...)` |
| `LocalDate.now()`, `ChronoUnit.between(...)`, `Calendar` arithmetic | `DateUtils` (`getCurrentDate`, `getDaysBetween`, `addDay`, `getAge`, …) |
| `MessageDigest.getInstance("SHA-256")` | `EncryptUtils.encrypt()` / `encryptSha256()` |
| `Cipher.getInstance("AES/...")` hand-rolled | `EncryptUtils.encryptAES()` / `decryptAES()` |
| `String.format("%,d", amount)` / `NumberFormat.getInstance().format(...)` | `StringUtils.setComma()` / `longToComma()` / `doubleToComma()` |
| `org.apache.commons.lang3.StringUtils.isEmpty/isBlank/…` | `kr.co.openlabs.fico.framework.utils.StringUtils.isEmpty/isBlank/…` |
| `org.springframework.util.StringUtils` trim / checks | FICO `StringUtils` |
| `org.springframework.beans.BeanUtils.copyProperties(...)` | `MapperUtils.convert(...)` |
| `new ModelMapper().map(...)` (own instance) | `MapperUtils` (pre-configured instance) |
| `ApplicationContextAware` implementation / `ApplicationContext.getBean()` | FICO `BeanUtils.getBean()` |
| `MessageSource.getMessage(...)` direct call | `MessageUtils.getMessage(...)` |
| `RequestContextHolder.currentRequestAttributes()` direct use | `RequestScopeUtils` |
| `BigDecimal.setScale(n, RoundingMode.X)`, `Math.round(...)` | `NumberUtils.setScalePrc(...)`, `NumberUtils.longRoundUp/Down/Off(...)` |
| `SecureRandom` for serial / sequence numbers | `NumberUtils.generateSecretLongNumber()` / `EncryptUtils.encryptNumberByBlake2b()` |
| `Integer.parseInt`/`Long.parseLong`/`Double.parseDouble` with manual null/exception handling | `NumberUtils.stringToInt/Long/Double(...)` |
| `Base64` / `GZIP` for ad-hoc compression (large messages) | `CompressionUtils.compressLzo()` / `decompressLzo()` |

This table is still only a quick index. Once you've picked a FICO method to switch to, confirm it in the catalog by following the rule below ("Always look it up in fico-mcp"). And even when nothing in this table fits, search the catalog before concluding "no FICO util exists."

## ⚠️ Most Important Rule — Always Look It Up in fico-mcp

Before you write a single line of calling code, and before you conclude "there is no Util for this," read the catalog yourself:

1. **Does the function exist?** Search `fico://utils/{keyword}`. The tables in this SKILL.md are only an index written by a human; they may be out of date. The catalog is the source of truth.
2. **What is the signature?** Read `fico://utils/class/{ClassName}`. Pick the overload whose parameters match your intent.
3. **How does it handle null / empty / boundary cases?** Read the description. If it does not say, the caller must defend; do not assume the Util does.
4. **Are there functions the table missed?** Search two or three intent-related keywords (e.g. `mask`, `format`, `convert`) before deciding to write your own.

> Guessing function names from this SKILL.md, or inventing signatures from intuition, is the most common failure mode. It produces compile errors and calls to functions that don't exist.

## Operating Procedure

1. **Identify intent**: date / string / number / mapping / response / message / encryption / compression / Bean / Scope / PB-specific / …
2. **Search the catalog**: `fico://utils/{keyword}` with English keywords for that intent. The substitution table above suggests class names.
3. **Read the class**: `fico://utils/class/{ClassName}` for every candidate class.
4. **Pick the function**: compare signatures and descriptions against your intent.
5. **Write the call**: `import` the `importInfo` FQCN and call `ClassName.methodName(...)`. Every Util is static.
6. **Re-check on doubt**: look it up again. Do not hallucinate function names or signatures.

## Package Paths (for imports)

| Module | Package | Typical classes |
|---|---|---|
| fico-fwk-core | `kr.co.openlabs.fico.framework.utils` | BeanUtils, CompressionUtils, DateUtils, EncryptUtils, FormatterUtils, MapperUtils, MemberCheckUtils, NumberUtils, RequestScopeUtils, StringUtils |
| fico-fwk-extension | `kr.co.openlabs.fico.framework.extension.utils` | CommonUtils, MessageUtils |
| framework-site-ext | `kr.co.koscom.pb.framework.site.ext.utils` | PBCommonUtils |

Always take the import from the row's `importInfo`. A class listed here but missing from the catalog is not registered in WebAdmin; tell the user instead of describing it from memory.

## Common Anti-Patterns

Easy to hand-write, but a Util already exists — **do not roll your own**:

- `str == null || str.isEmpty()` → `StringUtils.isEmpty(str)`
- `String.format("%,d", amount)` / hand-rolled comma formatting → `StringUtils.setComma(...)` / `longToComma(...)`
- Hand-rolled `substring` to star out account / SSN / card numbers → `StringUtils.masking(...)` / `automaskingView(...)`
- `new SimpleDateFormat("yyyyMMdd").format(new Date())` → `DateUtils.getCurrentDate()` and friends
- Manually computing the gap between two dates → `DateUtils.getDaysBetween(...)` / `getMonthsBetween(...)`
- Field-by-field `setXxx` copy between DTO and Entity → `MapperUtils.convert(...)`
- Manual snake_case-Map → VO transcription → `MapperUtils.convertFromUnderscoreToCamel(...)`
- Direct `MessageDigest.getInstance("SHA-256")` → `EncryptUtils.encrypt(...)` / `encryptSha256(...)`
- Hand-rolled AES → `EncryptUtils.encryptAES(...)` / `decryptAES(...)`
- `UUID.randomUUID()` for transaction tracing → `CommonUtils.generateGuid(prefix)` (OpenTelemetry-compatible 32-byte HEX)
- Hand-constructed response object → `CommonUtils.createCommonResponse(...)` or `PBCommonUtils.createErrorResponse(...)`
- Hard-coded message text → `MessageUtils.getMessage(code, args)` (i18n + `COM_MSG`)
- Parsing `System.getProperty("spring.profiles.active")` → `PBCommonUtils.isProduct()` / `isDevelop()`
- Hard-coding the max size of a VO List field → `PBCommonUtils.getMaxSize(vo, "fieldName")` (driven by `@FixedList(size)`)

## Call-Site Caveats

- **Every method is `static`** — never instantiate. Call via the class name directly.
- **Exceptions are wrapped in `CommonException`** — most internal `RuntimeException`s are re-thrown as `CommonException`. Account for that in your `catch`.
- **Check overload differences carefully** — methods with the same name often behave very differently depending on arguments (e.g. `StringUtils.compareString` has options for case-insensitive comparison and comparison length). Don't guess — read the class entries in fico-mcp and pick deliberately.
- **Encoding context** — fixed-length, masking, and padding methods handle EUC-KR vs. UTF-8 multi-byte differently. When you need legacy fixed-length compatibility, explicitly select the EUC-KR variants (`getEucKrPadding`, `ecdUtfToEucKr`, …). Check each function's description for which "length" it uses (character count vs. UTF-8 bytes vs. EUC-KR bytes) before choosing.
- **RequestScope dependency** — `RequestScopeUtils`, `PBCommonUtils.setAccountNo` / `setResponseMessage`, and `MessageUtils` (via `LocaleContextHolder`) behave differently or throw when there is no HTTP request context. In batch / daemon code, branch on `PBCommonUtils.isOnline()`.
- **`FormatterUtils.setXxx` is global** — those setters mutate JVM-wide state. Do not invoke them from business code; only from application bootstrap / configuration.

## Worked Example

If the user says "calculate the customer's western age and put it in the response":

1. **Intent**: age calculation, which is the date category.
2. **Search**: `fico://utils/age` returns `DateUtils.getAge(...)` rows.
3. **Read the class**: `fico://utils/class/DateUtils`. Pick the `getAge` overload whose parameters and description match (birth year, month, day → western age), and note what the description says about edge cases.
4. **Call site**:
   ```java
   import kr.co.openlabs.fico.framework.utils.DateUtils;   // importInfo
   ...
   int age = DateUtils.getAge(customer.getBirthYear(), customer.getBirthMonth(), customer.getBirthDay());
   ```
5. **Response wrapping**: search `fico://utils/CommonResponse` and read `fico://utils/class/CommonUtils` before building a JSON response.

Always follow this flow: **identify the category → search the catalog → read the class → call with the catalog's signature and import**.

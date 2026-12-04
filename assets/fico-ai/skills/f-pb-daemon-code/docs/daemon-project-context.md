---
paths:
  - "*-daemon/src/**"
---

# Project Context (daemon module) — EXAMPLE

> This is an EXAMPLE layout. `{...}` are placeholders: take the real module, package and paths from the current project. Never copy a value from this file.

## Base Package
`{PackagePath}` — the `-daemon` module's base package, found in the current project.

## Daemon Module Package Structure
`{PackageDir}` is `{PackagePath}` with `.` replaced by `/`.
```
src/main/java/{PackageDir}/
├── service/        # Daemon services (extends PBDaemonService<In, Out>)
├── model/vo/       # Fixed-length In/Out VOs
├── model/dto/      # DB parameter/result DTOs
└── mapper/         # MyBatis mapper interfaces
```

## Queue Routing (application.yml) — reference only, never edited by the skill
```yaml
daemon:
  queue:
    enabled: true
    listeners:
      - name: ...
        routing:
          services:
            "{ServiceId}": "{ServiceId}Service"
```

## Example Classes
- `service/{ServiceId}Service.java` — queue service (`@ConditionalOnProperty(name = "daemon.queue.enabled", havingValue = "true")`)
- `model/vo/{ServiceId}In.java` — flat fixed-length VO with field Javadoc

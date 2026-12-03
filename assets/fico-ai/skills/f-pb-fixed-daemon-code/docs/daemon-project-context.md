---
paths:
  - "*-daemon/src/**"
---

# Project Context (on-stk-ord daemon) — EXAMPLE

> This is an EXAMPLE project. Take the real module, package and paths from the current project.

## Base Package
`kr.co.koscom.pb.on.stk.ord.daemon`

## Daemon Module Package Structure
```
src/main/java/kr/co/koscom/pb/on/stk/ord/daemon/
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
            "SONAS002": "SONAS002Service"
```

## Example Classes
- `service/SONAS002Service.java` — queue service (`@ConditionalOnProperty(name = "daemon.queue.enabled", havingValue = "true")`)
- `model/vo/SONAS001In.java` — flat fixed-length VO with field Javadoc

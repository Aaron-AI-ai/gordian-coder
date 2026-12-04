# Planning Template

```
**Step 1: Instruction Analysis** ✓ Complete
- Program ID: {extracted_program_id}

**Step 2: Read Code Generation Rules**
- docs/pb-daemon-vo-rule.md, docs/pb-daemon-service-rule.md, rules/pb-comment-template.md

**Step 3: Retrieve Development Metadata**
- Fetch the spec (input/output fields) from the FICO MCP server
- Input or output fields empty → ask the user to register them in FICO Admin and stop

**Step 4: Project Analysis**
- Daemon module (`*-daemon`) and base package
- Target files must not exist yet (any existing file → tell the user and stop)

**Step 5: Code Generation (new files only)**
- {ServiceId}In.java (Input VO)
- {ServiceId}Out.java (Output VO)
- {ServiceId}Service.java (Queue daemon service, business logic TODO)

**Step 6: Code Verification**
- Queue annotations, generic types, doExecute signature, TODO, imports
- VO fields 1:1 with the spec, byte total

**Step 7: Registration Guide (no application.yml edit)**
- daemon.queue.listeners[*].routing.services → "{ServiceId}": "{ServiceId}Service"
```

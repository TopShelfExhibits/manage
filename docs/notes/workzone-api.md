# Workzone API Integration Notes

## What Workzone Is

Workzone is the project management platform our clients use. Projects inside Workzone have a structure
of **workspaces → projects → tasks**, where tasks serve as "sections" within a project (e.g. "Shop
Drawings", "Submittals", "Design Documents"). Our goal is to auto-upload exported PDFs to the correct
project section after export, keyed by our project identifier.

Our Workzone instance base URL is: `https://accesstca.sharedwork.com/api`

---

## Authentication

### OAuth2 Client Credentials Flow

```
POST /api/token
Content-Type: application/x-www-form-urlencoded

client_id=YOUR_CLIENT_ID
client_secret=YOUR_CLIENT_SECRET
grant_type=client_credentials
```

Response: `{ "access_token": "...", "token_type": "Bearer", "expires_in": ... }`

All subsequent calls require the header: `Authorization: Bearer {access_token}`

### Notes
- Credentials come from the "API Access" section of the Workzone admin panel.
- This is a machine-to-machine flow — no user browser prompt, unlike our Google Sheets auth.
- Tokens expire and need to be refreshed; the expiry is in the response. Cache and reuse within a session.
- VB.NET: use `System.Net.Http.HttpClient` or `System.Net.WebRequest`. No third-party DLLs needed.
- Secrets (client_id, client_secret) go in `SECRETS/workzone_credentials.json` (gitignored), following
  the same pattern as `SECRETS/google_client_secret.json`.

### VB.NET Token Fetch Sketch

```vb
Dim request As System.Net.HttpWebRequest = System.Net.WebRequest.Create(BaseUrl & "/token")
request.Method = "POST"
request.ContentType = "application/x-www-form-urlencoded"
Dim body As String = "client_id=" & clientId & "&client_secret=" & clientSecret & "&grant_type=client_credentials"
' ... write body, read response, deserialize with Newtonsoft.Json
```

Newtonsoft.Json is already in `RESOURCES\bin` — no new dependency.

---

## Full API Endpoint Reference

### WORKSPACES
| Method | Endpoint | Description |
|---|---|---|
| GET | `/workspaces` | List all workspaces |

Workspaces are the top-level containers. We probably operate in one workspace (or one per client).
Workspace IDs are needed to scope project lookups.

### PROJECTS
| Method | Endpoint | Description |
|---|---|---|
| GET | `/projects` | List projects (filter by state, workspace, category, user, date ranges) |
| POST | `/projects` | Create a new project |
| GET | `/projects/{projectID}` | Get one project by ID |
| PUT | `/projects/{projectID}` | Update project (description, category, responsible) |
| DELETE | `/projects/{projectID}` | Delete project |
| PUT | `/projects/updateState` | Change project state (active/complete/inactive/cancelled/archived) |
| GET | `/projects/customFields` | List custom field definitions (use `field_XXXX` params to set values) |

**Key filter params for GET /projects:**
- `projectState`: active (default), complete, inactive, cancelled, archived, all
- `workspaceID`: scope to one workspace
- `startDateRange` / `endDateRange` / `createDateRange`: thisMonth, lastMonth, thisYear, allTime
- `projectCategoryID`: filter by category
- `page` / `pageSize`: max 500 per page

### PROJECTS / TASKS
| Method | Endpoint | Description |
|---|---|---|
| GET | `/projects/{projectID}/tasks` | List tasks in a project |
| POST | `/projects/{projectID}/tasks` | Add a new task (name, description) |
| GET | `/projects/tasks` | All tasks across projects (filter by workspace, project, user, state, name) |
| PUT | `/projects/tasks/{taskID}` | Update a task (description, isComplete) |

**Task name matching:** `taskName` filter requires exact case-sensitive match. This means we need to agree
on exact section names (e.g. "Shop Drawings") and use them consistently for auto-routing.

### CATEGORIES
| Method | Endpoint | Description |
|---|---|---|
| GET | `/categories?categoryType=project` | List project categories |
| GET | `/categories?categoryType=task` | List task categories |

### REQUESTS (project intake forms)
| Method | Endpoint | Description |
|---|---|---|
| GET | `/requests/forms` | List request forms |
| GET | `/requests/forms/{formID}` | Get form structure (sections, questions, options) |
| POST | `/requests` | Submit a new project request |
| GET | `/requests` | List submitted requests |

Requests are Workzone's project intake system — not directly relevant to file uploads but could be used
to trigger a new project creation from iLogic when a new project is detected.

### USERS / GROUPS
| Method | Endpoint | Description |
|---|---|---|
| GET | `/users` | List users (filter by type, workspace) |
| GET | `/users/groups` | List user groups |

Needed if we ever want to assign tasks or responsible parties programmatically.

### RESOURCES
| Method | Endpoint | Description |
|---|---|---|
| GET | `/resources` | List resources |

### ODATA
| Method | Endpoint | Description |
|---|---|---|
| GET | `/odata/$metadata` | Returns all entity sets, fields, keys, relationships as XML |
| GET | `/odata/{tableName}` | Query any entity set with standard OData options |

**OData is the most important thing to investigate.** The Swagger spec only documents the REST wrapper;
the OData layer may expose entities (attachments, documents, files) that have no documented REST
equivalent. Fetching `$metadata` with an authenticated token will reveal the full data model.

### REPORTS
| Method | Endpoint | Description |
|---|---|---|
| GET | `/reports/statusByProject` | Project status report |
| GET | `/reports/timeByProject` | Hours by project |
| GET | `/reports/toDoList` | Upcoming tasks |

---

## Critical Gap: No File Upload Endpoint

**The documented API has no file upload, attachment, or document endpoint.** This is the central blocker.

The Workzone UI clearly supports file attachments on projects and tasks, so a backend upload mechanism
exists — it is simply not exposed in the published Swagger spec. Options:

1. **Check OData metadata** — highest-priority action. Call `/api/odata/$metadata` once authenticated
   and look for entity sets named `Files`, `Attachments`, `Documents`, or similar. If they exist with
   write operations, that's the path.

2. **Ask Workzone support** for undocumented upload endpoints. File upload APIs are sometimes excluded
   from public Swagger docs but available on request. Ask specifically about `multipart/form-data`
   upload to a project or task.

3. **Email-to-project** — Workzone may support emailing files into a project (many PM tools do). If so,
   generating and sending an email from VB.NET after export is a viable workaround. We already send
   notifications; this would be similar.

4. **FTP / SFTP drop** — Some Workzone plans support a watched folder. Check the account settings.

5. **Zapier / webhook bridge** — If Workzone supports webhooks or Zapier, we could POST a file URL
   (e.g. a Dropbox share link) to a webhook and have automation pick it up. Low-code but fragile.

---

## Project Matching Strategy

The key challenge is reliably mapping our `TopShelfProject.ProjectIdentifier` (e.g. `INFLO 2026 ATA`)
to a Workzone project.

### Approach A: Name Contains Match
```
GET /projects?projectState=active&pageSize=500
→ filter client-side: projects whose name contains our identifier
```
Fast and simple. Fails if Workzone project names don't include our identifier. Requires the Workzone
project to be named consistently (e.g. "INFLO 2026 ATA – Annual Tech Awards").

### Approach B: Custom Field
If Workzone lets us store a custom field (see `/projects/customFields`) with our project identifier,
we can search/filter by it reliably. Would need to be populated when the Workzone project is created.

### Approach C: OData Query
Once `$metadata` reveals fields, we can do an OData query like:
```
GET /odata/Projects?$filter=contains(Name, 'INFLO 2026 ATA')&$select=ID,Name
```

### Practical Setup
For the first implementation, Approach A with a client-side `Contains` check is simplest. A helper
function maps `ProjectIdentifier` → first matching Workzone `projectID`.

---

## Task / Section Routing

After finding the project, we need the right task (section) for the document type.

Proposed section name mapping (to agree on with clients / Workzone admin):

| Export type (our side) | Workzone task name |
|---|---|
| ALL ELEVATIONS | Shop Drawings |
| PANELS | Shop Drawings |
| PARTS LIST | Bill of Materials |
| SETUP | Shop Drawings |
| SPEC SHEET | Specifications |
| CUSTOM | (prompt user) |

These names must exactly match what exists in the Workzone project. The route:
1. `GET /projects/{projectID}/tasks`
2. Find the task whose name matches the target section name
3. If not found: optionally create it (`POST /projects/{projectID}/tasks`), or warn the user

---

## Proposed WORKZONE_HANDLER Module

Modeled after `GOOGLE_HANDLER.vb`. Lives in `RESOURCES/WORKZONE_HANDLER.vb`.

### Responsibilities
- Read credentials from `SECRETS/workzone_credentials.json`
- Acquire and cache a Bearer token (re-fetch when expired)
- `Connect(Interactive)` pattern — same as Google: one verified connection per rule session
- `FindProjectID(identifier)` → Long (or -1 if not found)
- `FindTaskID(projectID, taskName)` → Long (or -1)
- `UploadFile(projectID, taskID, filePath)` — once the upload endpoint is confirmed
- `GetProjects(workspaceID)` → list (for a UI picker if needed)

### Key Differences from GOOGLE_HANDLER
- No third-party auth DLL needed — standard `System.Net.Http.HttpClient` or `HttpWebRequest`
- Token is stateless (client_credentials) — no user browser auth, no token file, simpler
- No `System.Net.HttpListener` dependency (that's the painful one in Google)
- Newtonsoft.Json already available for JSON deserialization

### No new DLL references needed
`System.Net.Http` is part of .NET and available by name reference in iLogic headers. Newtonsoft.Json
is in `RESOURCES\bin`. The module compiles with standard header AddReferences.

---

## Integration Point: DRAWING EXPORT PDF

The natural place to trigger a Workzone upload is at the end of `DRAWING EXPORT PDF.vb`, after a
successful export.

Rough flow:
```
ExportPDF()                          ' existing
  → on success:
      workzoneID = FindProjectID(oProject.ProjectIdentifier)
      taskID = FindTaskID(workzoneID, MapExportTypeToSection(ExportType))
      UploadFile(workzoneID, taskID, ExportedFilePath)
```

UI considerations:
- Add a "Upload to Workzone" toggle in the export options dialog (rememberable, default on once configured)
- Show a brief non-blocking notification after upload: "Uploaded to Workzone: {project name} / {section}"
- A failed upload should log and notify but not block the export — the PDF is already saved locally
- `Connect(Interactive:=False)` on start: if no credentials saved, show a "Connect Workzone" button in
  the options dialog (same pattern as DRAWING SETUP's "Connect Google Sheets" button)

---

## Credentials File Format

`SECRETS/workzone_credentials.json` (gitignored):
```json
{
  "client_id": "YOUR_CLIENT_ID",
  "client_secret": "YOUR_CLIENT_SECRET",
  "base_url": "https://accesstca.sharedwork.com/api"
}
```

---

## Open Questions / Next Steps

1. **Fetch `/api/odata/$metadata`** with a real token → look for file/attachment entity sets.
   This determines whether uploads are possible at all via API.

2. **Email Workzone support** to ask:
   - Is there a file upload API endpoint not in the public Swagger spec?
   - What is the correct way to attach documents to a project or task via API?
   - Is there an email-to-project or watched-folder option on our plan?

3. **Confirm Workzone project naming convention** with whoever creates the Workzone projects.
   Our auto-match works best if project names reliably contain our identifier (e.g. "INFLO 2026 ATA").

4. **Confirm section/task names** that exist in a typical Workzone project, so the routing table above
   can be finalized.

5. **Decide scope**: upload on every export automatically, or add a dedicated "Publish to Workzone"
   button to the Export PDF options?

6. **API key management**: who generates the client_id/secret, and how do we distribute to multiple
   users? The `SECRETS/` folder is per-user (gitignored) but on the shared Dropbox drive, so one copy
   serves all users on `K:\`. Confirm this is acceptable or if each user needs their own credentials.

---

## Related Codebase Files

| File | Relevance |
|---|---|
| `RESOURCES/GOOGLE_HANDLER.vb` | Auth and HTTP pattern to follow |
| `RESOURCES/TOPSHELF_PROJECT.vb` | `ProjectIdentifier` for project matching |
| `DRAWING EXPORT PDF.vb` | Integration target; `ExportType` routing |
| `RESOURCES/LOGGING.vb` | `LogError`, `LogDebug` for upload errors |
| `SECRETS/workzone_credentials.json` | Will hold client_id/secret (create after getting API access) |
| `NOTES/workzone-api.md` | This file |

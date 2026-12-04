# Workzone Integration Plan

## Overview

Workzone is a project management and collaboration platform. If you get access to their API, it can become the central hub where project managers see all deliverables—inventory status, pack lists, reports—all in one place.

**Status:** Planning phase - awaiting Workzone API documentation confirmation

---

## Potential Document Types for Upload

### Automatically Generated

- **Pack lists** (PDF) - when a pack list is saved, upload to the Workzone task for that show
- **Inventory reports** - summary of what's packed, what's still needed
- **Item labels/barcodes** - for the physical items being packed
- **Shipping documentation** - tracking numbers, addresses, weights
- **Index mismatch reports** - resolution summaries sent to the show's project manager
- **Show readiness checklists** - confirming all inventory is accounted for

### On-Demand Generation

- **Production schedules** (PDF export)
- **Inventory manifests** for specific shows
- **Budget/cost reports** linked to shows
- **Timeline conflict reports** (overlapping shows/resources)

---

## Document Versioning Strategy

### Why Versioning is Better Than Creating New Docs

Instead of creating a new document every time (PackList v1, v2, v3), use Workzone's versioning API:

- **Clean project view** - One pack list document with versions
- **Change history** - Workzone shows who updated what and when
- **Rollback capability** - Easy to revert to previous version if needed
- **Audit trail** - Clear record of all changes for compliance
- **Smaller storage** - Workzone stores diffs, not full files each time

### Implementation Architecture

Track document references in CACHE sheet (like user data):

**New CACHE tab: "WorkzoneDocuments"**

```
Columns: ShowIdentifier, DocumentType, WorkzoneDocumentId, LocalVersion, LastUploadTime
Row example: ACME 2026 EXPO | PackList | doc_12345 | 3 | 2026-09-03T14:23:00Z
```

### Code Pattern

```javascript
// In workzone-utils.js
static async uploadOrUpdateDocument(deps, documentName, documentBlob, showIdentifier, documentType) {
  // 1. Look up if this show already has this document in Workzone
  const existingDoc = await deps.call(
    WorkzoneUtils.getExistingWorkzoneDocument,
    showIdentifier,
    documentType  // 'PackList', 'InventoryReport', etc.
  );

  if (existingDoc?.workzoneDocumentId) {
    // 2a. Document exists - upload as new version
    return await deps.call(
      WorkzoneService.uploadNewVersion,
      existingDoc.workzoneDocumentId,
      documentBlob,
      { versionNotes: `Generated ${new Date().toISOString()}` }
    );
  } else {
    // 2b. First time - create new document and store reference
    const newDoc = await deps.call(
      WorkzoneService.uploadDocument,
      documentName,
      documentBlob,
      showIdentifier
    );

    // Store reference for future versions
    await deps.call(
      WorkzoneUtils.storeDocumentReference,
      showIdentifier,
      documentType,
      newDoc.id,
      1  // version number
    );

    return newDoc;
  }
}
```

### Workflow in Your App

```javascript
// In api.js - mutation method
static async savePackList(crates, projectIdentifier) {
  // Existing save logic
  const success = await PackListUtils.savePackList(projectIdentifier, crates, ...);

  if (success) {
    // Generate PDF and upload/version to Workzone
    const pdfBlob = await generatePackListPDF(crates);
    await WorkzoneUtils.uploadOrUpdateDocument(
      deps,
      `PackList-${projectIdentifier}.pdf`,
      pdfBlob,
      projectIdentifier,
      'PackList'  // Document type
    );
  }

  return success;
}
```

---

## Comments & Communication

### Read Comments

Workzone API typically offers:

```
GET /tasks/{taskId}/comments
GET /projects/{projectId}/comments
```

```javascript
// In your app:
static async getWorkzoneCommentsForShow(deps, showIdentifier) {
  // Find Workzone project for show
  const project = await deps.call(WorkzoneUtils.findProjectForShow, showIdentifier);

  // Fetch all comments on that project
  const comments = await deps.call(
    WorkzoneService.getProjectComments,
    project.id
  );

  // Transform and return
  return comments.map(c => ({
    author: c.createdBy,
    text: c.text,
    timestamp: c.createdAt,
    mentions: c.mentionedUsers  // If supported
  }));
}
```

### Post Comments

```
POST /tasks/{taskId}/comments
POST /projects/{projectId}/comments
{ "text": "comment text", "mentionedUsers": [...] }
```

**From your inventory/pack list workflow:**

```javascript
// When inventory team completes packing
static async postProgressCommentToWorkzone(deps, showIdentifier, message) {
  const project = await deps.call(WorkzoneUtils.findProjectForShow, showIdentifier);

  return await deps.call(
    WorkzoneService.postComment,
    project.id,
    message,
    { mentionedUsers: [project.projectManager] }  // Auto-mention PM
  );
}

// Usage in your app:
await Requests.postProgressCommentToWorkzone(
  deps,
  'ACME 2026 EXPO',
  '✓ Pack list finalized - 47 items confirmed, ready for shipping'
);
```

### Practical Workflows

**1. Show Status Updates**

- Inventory team completes packing → auto-comment in Workzone
- All items accounted for → "Inventory check complete"
- Problems found → "⚠️ 3 items on backorder, ETA 2026-09-05"

**2. Two-Way Communication**

- Display Workzone comments in your dashboard
- Show project manager comments about schedule changes
- Alert inventory team: "PM says priority shifted, see Workzone"

**3. Audit Trail**

- Every pack list upload includes comment
- Track who approved what and when
- Link to discussions in Workzone

```javascript
// Pull recent comments for show dashboard
static async getRecentWorkzoneActivity(deps, showIdentifier, limit = 10) {
  const comments = await deps.call(
    WorkzoneUtils.getWorkzoneCommentsForShow,
    showIdentifier
  );

  return comments
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, limit)
    .map(c => ({
      author: c.author,
      message: c.text,
      time: formatTime(c.timestamp),
      icon: determineIcon(c.text)  // ✓, ⚠️, ✎, etc.
    }));
}
```

---

## Permission Scoping & Security

### OAuth Scopes

Workzone APIs typically support OAuth scopes like:

```
projects:read          // View projects
projects:write         // Modify projects
documents:read         // View documents
documents:write        // Upload/version documents
comments:read          // Read comments
comments:write         // Post comments
tasks:read             // View tasks
tasks:write            // Modify tasks
```

### Implementation

Store in CACHE User Data which scopes are authorized:

```javascript
// CACHE sheet, User Data tab
{
  workzoneToken: "...",
  workzoneScopes: ["projects:read", "documents:write", "comments:write"],
  workzoneRefreshToken: "...",
  workzoneAuthorizedAt: "2026-09-03T..."
}

// In workzone-service.js
static async uploadDocument(...) {
  const userData = await ApplicationUtils.getUserData();

  if (!userData.workzoneScopes?.includes('documents:write')) {
    throw new Error('Missing Workzone document write permission. Re-authorize in Settings.');
  }

  return await WorkzoneAPI.uploadDocument(...);
}
```

### Role-Based Permission Sets

```javascript
const WORKZONE_PERMISSION_SETS = {
  'viewer': {
    scopes: ['projects:read', 'documents:read', 'comments:read'],
    label: 'Can view Workzone data',
    description: 'Read-only access to projects and documents'
  },
  'contributor': {
    scopes: ['projects:read', 'documents:write', 'comments:write'],
    label: 'Can comment and upload documents',
    description: 'Post updates and manage pack list versions'
  },
  'manager': {
    scopes: ['projects:read', 'projects:write', 'documents:write', 'comments:write', 'tasks:write'],
    label: 'Can modify projects',
    description: 'Full project and task management'
  }
};

// In your app settings
static async authorizeWorkzoneAsRole(role) {
  const permissionSet = WORKZONE_PERMISSION_SETS[role];
  if (!permissionSet) throw new Error(`Unknown role: ${role}`);

  // Redirect to Workzone OAuth with scopes
  const authUrl = buildWorkzoneAuthURL({
    clientId: WORKZONE_CLIENT_ID,
    redirectUri: AUTH_REDIRECT_URI,
    scopes: permissionSet.scopes,
    state: encodeUserRole(role)
  });

  window.location.href = authUrl;
}
```

### Permission Checks in Mutations

```javascript
// In api.js
static async uploadPackListToWorkzone(packlistData, showIdentifier) {
  const userData = await ApplicationUtils.getUserData();
  const requiredScopes = ['projects:read', 'documents:write'];

  const hasPermission = requiredScopes.every(scope =>
    userData.workzoneScopes?.includes(scope)
  );

  if (!hasPermission) {
    throw new Error(
      `Insufficient permissions. Required: ${requiredScopes.join(', ')}`
    );
  }

  // Proceed with upload
  return await WorkzoneUtils.uploadOrUpdateDocument(
    packlistData,
    showIdentifier
  );
}
```

### Security Best Practices

1. **Minimal scopes** - Request only what you need
2. **Scope validation** - Check before every mutation
3. **Token rotation** - Refresh tokens periodically
4. **Audit logging** - Track who accessed what
5. **No credential storage** - Never save password, only OAuth tokens

```javascript
// Audit log example
static async logWorkzoneAction(action, details) {
  const username = authState.user?.email;
  const timestamp = new Date().toISOString();

  await ApplicationUtils.appendAuditLog({
    service: 'workzone',
    action,      // 'document_upload', 'comment_posted', etc.
    user: username,
    timestamp,
    projectId: details.projectId,
    status: details.success ? 'success' : 'failed',
    error: details.error || null
  });
}
```

---

## 3-Layer Integration Strategy

### Layer 1: Read-Only Display (Easiest Entry Point) ⭐ START HERE

Pull Workzone data and display it alongside your Production Schedule.

**Features:**

- Show project status badges next to each show
- Display Workzone task deadlines alongside your ship/return dates
- Show resource availability from Workzone in your production manager column
- Warn about overlapping projects or resource conflicts

**Implementation:**

- Create new `workzone-service.js` in `google_sheets_services/` folder
- Expose Workzone data through API layer
- Add read-only display components to ScheduleTable
- Use existing cache invalidation pattern

**Risk:** LOW - Read-only, graceful failure if Workzone unavailable

---

### Layer 2: Bi-Directional Sync (Medium Complexity)

Sync data between systems - inventory team posts updates, Workzone stays current.

**Features:**

- Auto-create Workzone tasks when a show is added to your Production Schedule
- Update Workzone project status when your pack lists hit milestones
- Keep production manager assignments synced
- Link inventory items to Workzone deliverables
- Post progress comments automatically

**Implementation:**

- Add mutation methods to your API (`syncShowToWorkzone`, `updateWorkzoneStatus`, `postProgressComment`)
- Create sync logic in `workzone-utils.js` in abstraction layer
- Let cache invalidation cascade updates
- Implement document versioning strategy

**Risk:** MEDIUM - Requires careful error handling for failed syncs

---

### Layer 3: Intelligent Automation (Advanced)

Full system integration with smart workflows.

**Features:**

- Auto-adjust your ship dates if Workzone milestones shift
- Alert inventory when Workzone shows resource constraints
- Generate unified reports combining schedule + project + inventory data
- Auto-generate pack lists based on Workzone deliverables/phases
- Analyze show complexity and provide work estimate reporting

**Implementation:**

- Add intelligent matching and decision logic
- Create background analysis jobs
- Implement bi-directional watchers for data changes

**Risk:** HIGH - Complex logic, potential for cascading changes

---

## Integration Points in Your Current Code

### 1. API Layer (`api.js`)

Add Workzone methods that follow your existing pattern:

```javascript
static async getWorkzoneProjectsForShow(deps, showIdentifier) {
  return await deps.call(WorkzoneUtils.findProjectsForShow, showIdentifier);
}

static async syncShowToWorkzone(showData, projectId) {
  // MUTATION METHOD - no deps parameter
  return await WorkzoneService.syncProject(showData, projectId);
}

static async uploadPackListToWorkzone(packlistData, showIdentifier) {
  // MUTATION METHOD - no deps parameter
  return await WorkzoneUtils.uploadOrUpdateDocument(
    packlistData,
    showIdentifier,
    'PackList'
  );
}
```

### 2. Google Sheets Services Layer

Create `workzone-service.js`:

```javascript
// Mirrors how GoogleSheetsData.js works
class WorkzoneService {
  static async getProject(projectId) {
    // OAuth token from AuthSession
    const token = await AuthSession.getToken();
    const response = await fetch(`${WORKZONE_API_URL}/projects/${projectId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    return response.json();
  }

  static async uploadDocument(documentName, documentBlob, projectId) {
    const token = await AuthSession.getToken();
    const formData = new FormData();
    formData.append("file", documentBlob);
    formData.append("name", documentName);

    const response = await fetch(
      `${WORKZONE_API_URL}/projects/${projectId}/documents`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      },
    );
    return response.json();
  }

  static async uploadNewVersion(documentId, documentBlob, options = {}) {
    const token = await AuthSession.getToken();
    const formData = new FormData();
    formData.append("file", documentBlob);
    if (options.versionNotes) {
      formData.append("versionNotes", options.versionNotes);
    }

    const response = await fetch(
      `${WORKZONE_API_URL}/documents/${documentId}/upload`,
      {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      },
    );
    return response.json();
  }

  static async getProjectComments(projectId) {
    const token = await AuthSession.getToken();
    const response = await fetch(
      `${WORKZONE_API_URL}/projects/${projectId}/comments`,
      {
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    return response.json();
  }

  static async postComment(projectId, text, options = {}) {
    const token = await AuthSession.getToken();
    const response = await fetch(
      `${WORKZONE_API_URL}/projects/${projectId}/comments`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          text,
          mentionedUsers: options.mentionedUsers || [],
        }),
      },
    );
    return response.json();
  }
}
```

### 3. Abstraction Layer

Create `workzone-utils.js`:

```javascript
// Mirrors how production-utils.js works
class workzoneUtils_uncached {
  static async findProjectForShow(deps, showIdentifier) {
    // Use your existing identifier matching logic
    const projects = await deps.call(WorkzoneService.getAllProjects);

    return GetTopFuzzyMatch(
      showIdentifier,
      projects.map((p) => p.name),
      projects.map((p) => p.id),
    );
  }

  static async getExistingWorkzoneDocument(deps, showIdentifier, documentType) {
    const docReferences = await deps.call(
      Database.getData,
      "CACHE",
      "WorkzoneDocuments",
    );

    return docReferences.find(
      (doc) =>
        doc.showIdentifier === showIdentifier &&
        doc.documentType === documentType,
    );
  }

  static async storeDocumentReference(
    deps,
    showIdentifier,
    documentType,
    documentId,
    version,
  ) {
    // Store reference in CACHE sheet for future uploads
    const newRow = {
      showIdentifier,
      documentType,
      workzoneDocumentId: documentId,
      localVersion: version,
      lastUploadTime: new Date().toISOString(),
    };

    await Database.appendSheetRow("CACHE", "WorkzoneDocuments", newRow);
  }
}
```

### 4. Caching

Reuse your `wrapMethods()` pattern—Workzone data caches just like Google Sheets data:

```javascript
// At bottom of api.js, in wrapMethods call
const Requests = wrapMethods(Requests_uncached, {
  cacheTag: "api",
  persistentMethods: [],
  cutoffMethods: [
    // Add these to avoid unnecessary cascading
    "getWorkzoneProjectsForShow",
    "getRecentWorkzoneActivity",
  ],
});
```

### 5. Components

Add Workzone panels to `ScheduleTable.js` and related views:

```javascript
// In ScheduleTable template
<div class="schedule-table-workzone-panel">
  <h4>Workzone Project</h4>
  <div v-if="currentShow?.workzoneProject">
    <p>{{ currentShow.workzoneProject.name }}</p>
    <p>Status: {{ currentShow.workzoneProject.status }}</p>
    <div class="workzone-comments">
      <h5>Recent Activity</h5>
      <div v-for="comment in workzoneComments" :key="comment.id">
        <strong>{{ comment.author }}</strong>
        <p>{{ comment.text }}</p>
        <small>{{ formatTime(comment.timestamp) }}</small>
      </div>
    </div>
  </div>
  <div v-else class="workzone-not-linked">
    <p>Not linked to Workzone</p>
    <button @click="linkToWorkzone">Link Project</button>
  </div>
</div>
```

---

## Identifier Matching Strategy

Your existing fuzzy matching will be critical:

```javascript
// Use your existing identifier computation
const showIdentifier = await deps.call(
  ProductionUtils.computeIdentifier,
  row.Show,
  row.Client,
  row.Year,
);

// Match against Workzone project names using GetTopFuzzyMatch
const workzoneProject = GetTopFuzzyMatch(
  showIdentifier,
  workzoneProjects.map((p) => p.name),
  workzoneProjects.map((p) => p.id),
  2.5, // Fuzziness threshold
);
```

This prevents cross-year mismatches and handles variations in naming.

---

## Cache Invalidation

Your existing cache layer handles it:

```javascript
// When you sync/upload to Workzone
await invalidateCache(
  [
    {
      namespace: "workzone",
      methodName: "getWorkzoneProjectsForShow",
      args: [showIdentifier],
    },
    {
      namespace: "workzone",
      methodName: "getRecentWorkzoneActivity",
      args: [showIdentifier],
    },
  ],
  true,
); // Immediately invalidate
```

---

## File Generation for Upload

For PDF generation, you'll need a library. Options:

### Option 1: `jsPDF` + `html2pdf` (ES modules)

```bash
npm install jspdf html2pdf.js
```

```javascript
// Generate pack list PDF
static async generatePackListPDF(packlistData) {
  const element = document.createElement('div');
  element.innerHTML = renderPackListHTML(packlistData);

  const pdf = await html2pdf()
    .set({
      margin: 10,
      filename: `packlist-${packlistData.showIdentifier}.pdf`,
      image: { type: 'jpeg', quality: 0.98 },
      html2canvas: { scale: 2 },
      jsPDF: { orientation: 'portrait', unit: 'mm', format: 'a4' }
    })
    .from(element)
    .outputPdf('blob');

  return pdf;
}
```

### Option 2: `pdfkit` (Node.js or backend)

If you have a backend service, generate PDFs server-side then upload.

---

## Next Steps to Confirm

Before implementing, you need to verify Workzone's API details:

1. **Authentication Type**
   - [ ] OAuth 2.0 with scopes?
   - [ ] API key with roles?
   - [ ] Bearer tokens?
   - [ ] Service accounts?

2. **Available Endpoints**
   - [ ] Projects API
   - [ ] Documents API (upload, versioning)
   - [ ] Comments API
   - [ ] Tasks API
   - [ ] Team members API

3. **Permission Model**
   - [ ] What scopes/permissions are available?
   - [ ] Can you scope access per project?
   - [ ] Do they support read-only roles?

4. **Rate Limits**
   - [ ] Requests per minute/hour?
   - [ ] File upload size limits?
   - [ ] Batch operation limits?

5. **Document Versioning**
   - [ ] How do they handle versions?
   - [ ] Can you upload a new version of existing doc?
   - [ ] Do they provide version history?

**Where to find this:**

- Workzone admin panel → Integrations/API section
- Workzone support documentation
- Workzone developer/support contact

---

## User Experience Example

### Production Schedule with Workzone Integration

```
┌─ Production Schedule ─────────────────────────────────────────┐
│                                                                 │
│ ACME 2026 EXPO          | Booth# | Ship      | Return   | WZ   │
│ ─────────────────────────────────────────────────────────────│
│ Upcoming - On Track     | 101-5  | 2026-09-15| 2026-10-01| ✓    │
│ ⚠️ 3 items on backorder |        |           |          |      │
│ Latest: "ETA 09-18"     |        |           |          |      │
│                                                                 │
│ SUMMIT EXPO 2026        | 50-1   | 2026-09-10| 2026-09-25| ✓    │
│ ✓ Pack list ready       |        |           |          |      │
│ Inventory verified      |        |           |          |      │
│ Doc versions: PackList (v2), InventoryReport (v1)             │
│                                                                 │
│ DESIGN CONF 2026        | 200    | 2026-09-20| 2026-10-05| ✗    │
│ Not linked to Workzone  |        |           |          |      │
│ [ Link to Project ]                                            │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
```

---

## Potential Challenges & Solutions

| Challenge                    | Solution                                                         |
| ---------------------------- | ---------------------------------------------------------------- |
| Workzone auth token expiry   | Use token refresh pattern already in AuthSession                 |
| Show → Project name matching | Use existing fuzzy matching + NameOverrides table                |
| Rate limiting                | Batch requests, implement request queue (priority system exists) |
| Network failures             | Cache all data, retry with exponential backoff, alert user       |
| Duplicate documents          | Check WorkzoneDocuments cache before creating new doc            |
| Permission errors            | Validate scopes before mutation, show clear error messages       |
| Offline mode                 | Graceful degradation - cache local, sync when reconnected        |
| Cascading updates            | Careful audit logging, implement idempotency tokens              |

---

## Timeline Estimate

**Layer 1 (Read-Only):** 2-3 weeks

- Workzone auth integration
- Basic data fetching
- Display components
- Testing

**Layer 2 (Bi-Directional):** 3-4 weeks

- Document upload/versioning
- Comment syncing
- Error handling & retries
- Audit logging

**Layer 3 (Automation):** 2-3 weeks

- Workflow automation
- Intelligent matching
- Background jobs
- Advanced analytics

---

## References & Related Code

- **Auth model:** Based on [docs/js/auth/](auth/) architecture
- **Caching:** Mirrors [docs/notes/caching-tab-structure.md](caching-tab-structure.md)
- **API pattern:** Follows [docs/js/data_management/api.js](api.js) structure
- **Identifier matching:** Uses [docs/js/data_management/abstraction/production-utils.js](production-utils.js) logic
- **Mutation handling:** Follows [docs/js/data_management/index.js](index.js) mutation rules

---

## Questions to Answer

- [ ] Does your team use Workzone currently for project management?
- [ ] Who would be the primary users of the integrated view? (PM, inventory, both?)
- [ ] What's the most critical piece to integrate first?
- [ ] Do you have an existing Workzone API integration with other systems to learn from?
- [ ] What's your data retention/privacy policy regarding uploading to Workzone?
- [ ] Should inventory team be able to see Workzone data, or just PMs?
